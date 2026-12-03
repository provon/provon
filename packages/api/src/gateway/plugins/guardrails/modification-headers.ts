import type { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';
import type { GuardrailDecision } from '@provon/guardrails/types';

export const GUARDRAIL_MODIFIED_HEADER = 'x-provon-guard-modified';
export const GUARDRAIL_REDACTION_COUNT_HEADER = 'x-provon-guard-redaction-count';

/**
 * Machine-readable signal that an allowed exchange was rewritten before
 * delivery: either a redaction vault holds replaced values (including inline
 * stream redactions that never produce a decision), or a `transform` rule
 * rewrote the request/response body (e.g. max-token truncation).
 *
 * Blocked exchanges return null: a 409 already carries its own guardrail
 * headers and the client never receives a modified success response. Audit
 * observations never rewrite bytes and are not a modification.
 */
export function guardrailModificationHeaders(input: {
  decisions: readonly GuardrailDecision[];
  vault?: RedactionTokens;
}): Record<string, string> | null {
  const blocked = input.decisions.some((decision) => decision.action === 'block');
  if (blocked) return null;

  const redactionTotal = input.vault?.redactionCounts().total ?? 0;
  const rewriteCount = input.decisions.filter((decision) => decision.action === 'transform').length;
  if (redactionTotal === 0 && rewriteCount === 0) return null;

  return {
    [GUARDRAIL_MODIFIED_HEADER]: 'true',
    ...(redactionTotal > 0 ? { [GUARDRAIL_REDACTION_COUNT_HEADER]: String(redactionTotal) } : {}),
  };
}
