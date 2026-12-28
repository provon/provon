import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { resolveGatewayTraceBoundary } from '@provon/gateway/request/context';
import type { GuardrailModelCapabilities } from '../../../host-adapters/guardrail-model-invoker.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { requireGatewayRequestContext } from '../state.js';
import { appendModelReviewSpans } from './state.js';

/**
 * Guardrail model capabilities bound to the gateway request context. Checker
 * calls join the request's trace; unset rule models already carry Auto Router
 * so no project-level default model is resolved here.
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
  };
}
