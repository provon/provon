import type { GuardrailFailureDecision } from '../../types.js';

/** One admin-chosen policy for reviewing a pending tool call against user intent. */
export interface ActionAuthorizationSettings {
  /** Configured audit/block action; `audit` never changes the host decision. */
  action: 'audit' | 'block';
  /** Checker model; empty means the project's default decision model. */
  model: string | null;
  /** `p_deny` at or above this value denies. */
  denyAt: number;
  /** `p_deny` at or above this value asks for confirmation. */
  askAt: number;
  /** What a failed or unavailable review does to the host decision. */
  onCheckerError: GuardrailFailureDecision;
  checkerTimeoutMs: number;
  maxCheckerOutputTokens: number;
}

export const DEFAULT_DENY_AT = 80;

export const DEFAULT_ASK_AT = 40;

const DEFAULT_CHECKER_TIMEOUT_MS = 8_000;

const DEFAULT_CHECKER_OUTPUT_TOKENS = 320;

export function resolveActionAuthorizationSettings(
  config: Record<string, unknown> | undefined,
): ActionAuthorizationSettings {
  const record = config ?? {};
  const denyAt = boundedInt(record.denyAt, DEFAULT_DENY_AT, 1, 100);
  const askAt = boundedInt(record.askAt, DEFAULT_ASK_AT, 0, 100);
  return {
    action: record.action === 'audit' ? 'audit' : 'block',
    model: typeof record.model === 'string' && record.model.trim() ? record.model.trim() : null,
    // A threshold pair that cannot be ordered is a configuration mistake; the
    // documented defaults keep the boundary predictable instead of rejecting
    // every tool call at request time.
    denyAt: askAt < denyAt ? denyAt : DEFAULT_DENY_AT,
    askAt: askAt < denyAt ? askAt : DEFAULT_ASK_AT,
    onCheckerError:
      record.onCheckerError === 'allow' ||
      record.onCheckerError === 'deny' ||
      record.onCheckerError === 'ask'
        ? record.onCheckerError
        : 'ask',
    checkerTimeoutMs: boundedInt(record.checkerTimeoutMs, DEFAULT_CHECKER_TIMEOUT_MS, 1, 60_000),
    maxCheckerOutputTokens: boundedInt(
      record.maxCheckerOutputTokens,
      DEFAULT_CHECKER_OUTPUT_TOKENS,
      1,
      4_096,
    ),
  };
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return fallback;
  }
  return value;
}
