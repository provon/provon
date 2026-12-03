import type { GuardrailDecision } from '@provon/guardrails/types';
import { guardrailDecisionDetail } from '@provon/guardrails/decision';
const MAX_BLOCK_DECISION_DETAILS = 20;

export function guardrailBlockResponse(input: {
  /** The blocking decision represented by the top-level response fields. */
  decision: GuardrailDecision;
  /**
   * Every decision recorded for this exchange, in evaluation order. Callers
   * without access to the exchange list omit it and the response carries the
   * single blocking decision. Capped to keep the error body bounded.
   */
  decisions?: readonly GuardrailDecision[];
  requestId: string;
}): Response {
  const decisions = (input.decisions ?? [input.decision]).slice(0, MAX_BLOCK_DECISION_DETAILS);
  return new Response(
    JSON.stringify({
      error: {
        message: 'Provon Gateway blocked this exchange because a guardrail was triggered.',
        type: 'provon_gateway_guard',
        code: 'PROVON_GATEWAY_GUARD_TRIGGERED',
        param: null,
        retryable: false,
        details: {
          pluginId: input.decision.pluginId,
          action: input.decision.action,
          direction: input.decision.direction,
          category: input.decision.category ?? null,
          decisions: decisions.map(guardrailDecisionDetail),
        },
      },
    }),
    {
      status: 409,
      headers: {
        'content-type': 'application/json',
        'x-provon-guard-triggered': 'true',
        'x-provon-guard-plugin-id': input.decision.pluginId,
        'x-provon-guard-action': input.decision.action,
        'x-provon-request-id': input.requestId,
      },
    },
  );
}
