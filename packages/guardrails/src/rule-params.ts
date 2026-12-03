import type { GuardrailAction } from './types.js';

/**
 * Reads the configured action. An absent action defaults to `audit`; a
 * present but unrecognized action throws, because downgrading it to audit
 * would fail open on a rule the administrator intended to enforce. Stored
 * configs are validated at write time by the guardrail catalog's
 * assertGuardrailPluginAction.
 */
export function configuredGuardrailAction(
  config: Record<string, unknown> | undefined,
): GuardrailAction {
  const action = config?.action;
  if (action === undefined) return 'audit';
  if (action === 'block' || action === 'transform' || action === 'audit') {
    return action;
  }
  throw new Error(`unknown guardrail action: ${JSON.stringify(action)}`);
}

export function guardrailDirectionEnabled(
  config: Record<string, unknown> | undefined,
  direction: 'input' | 'output',
): boolean {
  const directions = config?.directions;
  if (Array.isArray(directions)) return directions.includes(direction);
  const configuredDirection = config?.direction;
  if (configuredDirection === 'input' || configuredDirection === 'output') {
    return configuredDirection === direction;
  }
  return true;
}

export function integerParam(
  params: Record<string, unknown> | undefined,
  key: string,
  fallback: number,
): number {
  const value = params?.[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function stringSetParam(
  params: Record<string, unknown> | undefined,
  key: string,
): Set<string> | null {
  const value = params?.[key];
  if (!Array.isArray(value)) return null;
  const normalized = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return normalized.length > 0 ? new Set(normalized) : null;
}
