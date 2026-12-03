import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GuardrailModelCapabilities } from '../../../host-adapters/guardrail-model-invoker.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { requireGatewayRequestContext, stateValue } from '../state.js';
import { GUARDRAIL_STATE } from './state.js';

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
  return {
    invokeModel: async (request) =>
      (await client.decide({ ...request, requestContext: requireGatewayRequestContext(ctx) }))
        .content,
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
