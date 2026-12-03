import type { RequestContext } from '@provon/auth/request-context';
import type { InvokeGuardrailModel } from '@provon/guardrails/model-call';
import type { GatewayModelClient } from './gateway-model-client.js';

export interface GuardrailModelCapabilities {
  invokeModel?: InvokeGuardrailModel;
  resolveDefaultModel?: () => Promise<string | null>;
}

/**
 * Adapts the Gateway model port into the guardrail model capabilities. A
 * checker call may target a decision model; an unnamed model resolves to the
 * project's default decision model once per evaluation.
 */
export function guardrailModelCapabilities(input: {
  modelClient?: GatewayModelClient;
  requestContext: () => RequestContext;
}): GuardrailModelCapabilities {
  const client = input.modelClient;
  if (!client) return {};
  let defaultModel: Promise<string | null> | undefined;
  return {
    invokeModel: async (request) =>
      (await client.decide({ ...request, requestContext: input.requestContext() })).content,
    resolveDefaultModel: () => {
      defaultModel ??= client.resolveDefaultDecisionModel(input.requestContext()).catch(() => null);
      return defaultModel;
    },
  };
}
