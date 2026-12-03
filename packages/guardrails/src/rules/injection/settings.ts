import { INJECTION_CATEGORIES } from './heuristics.js';

export const INJECTION_GUARDRAIL_PLUGIN_ID = 'provon.guard.injection';

const DEFAULT_CHECKER_TIMEOUT_MS = 15000;

const DEFAULT_CHECKER_OUTPUT_TOKENS = 256;

export interface InjectionSettings {
  action: 'audit' | 'block';
  model: string | null;
  checkerTimeoutMs: number;
  maxCheckerOutputTokens: number;
  failOpen: boolean;
  caching: boolean;
}

export function resolveInjectionSettings(
  config: Record<string, unknown> | undefined,
): InjectionSettings {
  const action = config?.action === 'audit' ? 'audit' : 'block';
  const model =
    typeof config?.model === 'string' && config.model.trim() ? config.model.trim() : null;
  const timeout =
    typeof config?.checkerTimeoutMs === 'number' &&
    Number.isInteger(config.checkerTimeoutMs) &&
    config.checkerTimeoutMs > 0
      ? config.checkerTimeoutMs
      : DEFAULT_CHECKER_TIMEOUT_MS;
  const maxTokens =
    typeof config?.maxCheckerOutputTokens === 'number' &&
    Number.isInteger(config.maxCheckerOutputTokens) &&
    config.maxCheckerOutputTokens > 0
      ? config.maxCheckerOutputTokens
      : DEFAULT_CHECKER_OUTPUT_TOKENS;
  return {
    action,
    model,
    checkerTimeoutMs: timeout,
    maxCheckerOutputTokens: maxTokens,
    failOpen: config?.onCheckerError === 'open',
    caching: config?.caching !== false,
  };
}

export function assertInjectionParams(action: unknown, params: Record<string, unknown>): void {
  if (action !== 'audit' && action !== 'block') {
    throw new Error(
      `injection guardrail action must be 'audit' or 'block', got ${JSON.stringify(action)}`,
    );
  }
  if (params.model !== undefined && typeof params.model !== 'string') {
    throw new Error('injection guardrail model must be a string');
  }
  if (
    params.onCheckerError !== undefined &&
    params.onCheckerError !== 'open' &&
    params.onCheckerError !== 'closed'
  ) {
    throw new Error("injection guardrail onCheckerError must be 'open' or 'closed'");
  }
  if (Array.isArray(params.categories)) {
    const known = new Set<string>(INJECTION_CATEGORIES);
    for (const category of params.categories) {
      if (typeof category !== 'string' || !known.has(category)) {
        throw new Error(`unknown injection guardrail category: ${JSON.stringify(category)}`);
      }
    }
  }
  for (const flag of ['scanUserMessages', 'scanToolResults', 'caching']) {
    if (params[flag] !== undefined && typeof params[flag] !== 'boolean') {
      throw new Error(`injection guardrail ${flag} must be a boolean`);
    }
  }
  if (
    params.suspiciousThreshold !== undefined &&
    (typeof params.suspiciousThreshold !== 'number' || params.suspiciousThreshold < 1)
  ) {
    throw new Error('injection guardrail suspiciousThreshold must be a positive integer');
  }
  if (
    params.checkerTimeoutMs !== undefined &&
    (typeof params.checkerTimeoutMs !== 'number' || params.checkerTimeoutMs <= 0)
  ) {
    throw new Error('injection guardrail checkerTimeoutMs must be a positive number');
  }
}
