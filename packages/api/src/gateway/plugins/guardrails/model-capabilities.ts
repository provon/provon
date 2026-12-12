import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { resolveGatewayTraceBoundary } from '@provon/gateway/request/context';
import type { GuardrailModelCapabilities } from '../../../host-adapters/guardrail-model-invoker.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { requireGatewayRequestContext, stateValue } from '../state.js';
import { GUARDRAIL_STATE, appendModelReviewSpans } from './state.js';

/**
 * Guardrail model capabilities memoized on the request context. The default
 * decision model is resolved at most once per request, including repeated
 * incremental output passes.
 */
export function guardrailModelCapabilitiesFor(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): GuardrailModelCapabilities {
  const client = input.opts.modelInvoker;
  if (!client) return {};
  const trace = resolveGatewayTraceBoundary(ctx.request.headers, ctx.requestId);
  return {
    invokeModel: async (request) => {
      const result = await client.decide({
        ...request,
        requestContext: requireGatewayRequestContext(ctx),
        // Review spans join the request that triggered them; the settlement
        // stage writes them only if that request's trace is retained.
        trace: { traceId: trace.traceId, parentSpanId: ctx.requestId, purpose: 'guardrail' },
      });
      appendModelReviewSpans(ctx, result.traceSpans ?? []);
      return result.content;
    },
    resolveDefaultModel: () => {
      let pending = stateValue<Promise<string | null>>(ctx, GUARDRAIL_STATE.defaultDecisionModel);
      if (!pending) {
        pending = client
          .resolveDefaultDecisionModel(requireGatewayRequestContext(ctx))
          .catch(() => null);
        ctx.state.set(GUARDRAIL_STATE.defaultDecisionModel, pending);
      }
      return pending;
    },
  };
}
