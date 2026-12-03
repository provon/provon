import type { UsageMeter } from './meters.js';

/**
 * Neutral fact meter for model token usage: the provider-reported token
 * counts consumed by one model call, stored as an exclusive token-usage
 * breakdown.
 *
 * This is a physical quantity, not money. Commercial deployments price these
 * counts against a per-model rate snapshot and debit a commercial money
 * allowance; the physical counts and the money debit stay in separate
 * taxonomies on purpose — BYOK calls have token usage but draw zero credit.
 * One model-token fact is emitted per settled reservation, keyed by
 * the reservation id, so settlement replay stays idempotent under the
 * `(organization, meter, meteredObjectId)` unique index.
 */
export const MODEL_TOKENS_METER = 'model_tokens' as const satisfies UsageMeter;

/** Exclusive, provider-aligned token-usage fields (OTel GenAI / Anthropic names). */
export const TOKEN_USAGE_FIELDS = [
  'input',
  'cacheRead',
  'cacheWrite',
  'output',
  'reasoning',
] as const;

export type TokenUsageField = (typeof TOKEN_USAGE_FIELDS)[number];

/**
 * Provider-reported token usage split into the fields that carry distinct
 * prices. Input excludes cached tokens (cache reads and cache writes); output
 * excludes reasoning tokens. Every field is a non-negative safe integer and
 * the five counts sum to the fact's total `units`.
 */
export interface TokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

/** Summed physical token usage over a query window; `total` is the units sum. */
export interface TokenUsageTotals extends TokenUsage {
  total: number;
}

export function emptyTokenUsageTotals(): TokenUsageTotals {
  return { total: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
}

/**
 * Validate one fact's token usage: non-negative safe integers whose sum
 * equals the fact's already-validated total units. Throws instead of
 * persisting a fact whose breakdown drifts from its total.
 */
export function assertTokenUsage(tokenUsage: TokenUsage, units: number): TokenUsage {
  const validated = {} as TokenUsage;
  for (const field of TOKEN_USAGE_FIELDS) {
    const value = tokenUsage[field];
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error(`Token usage ${field} must be a non-negative safe integer`);
    validated[field] = value;
  }
  const total = TOKEN_USAGE_FIELDS.reduce((sum, field) => sum + validated[field], 0);
  if (total !== units)
    throw new Error(`Token usage must sum to ${units} units but summed to ${total}`);
  return validated;
}
