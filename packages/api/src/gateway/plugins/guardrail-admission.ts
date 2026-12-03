import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import { blockingGuardrailDecision } from '@provon/guardrails/decision';
import { guardrailBlockResponse } from './guardrails/block-response.js';
import { guardrailDecisionsOf } from './guardrails/state.js';

/** Turn a completed input decision into a response before any upstream attempt. */
export function createGatewayGuardrailAdmissionPlugin(): GatewayPlugin {
  return {
    id: 'provon.guard.admission',
    category: 'guardrail',
    version: 1,
    priority: 1000,
    phases: {
      upstream_select: (ctx) => {
        const decisions = guardrailDecisionsOf(ctx);
        const decision = blockingGuardrailDecision(decisions);
        if (decision?.action !== 'block') return;
        const response = guardrailBlockResponse({
          decision,
          decisions,
          requestId: ctx.requestId,
        });
        const attempt = ctx.attempts[0];
        if (attempt)
          ctx.execution = {
            response,
            attempt,
            upstreamUrl: '',
            responseShape: attempt.provider,
            attemptSpans: [],
          };
        return { kind: 'respond', response, halt: false };
      },
    },
  };
}
