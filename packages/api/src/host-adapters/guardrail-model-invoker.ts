import type { RequestContext } from '@provon/auth/request-context';
import type { InvokeGuardrailModel } from '@provon/guardrails/model-call';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayModelClient, GatewayModelTraceContext } from './gateway-model-client.js';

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
  /** The trace this evaluation belongs to, when the caller supplied one. */
  trace?: GatewayModelTraceContext;
  /** Receives collected review spans for the caller to attach. */
  onTraceSpans?: (spans: readonly OTelSpan[]) => void;
}): GuardrailModelCapabilities {
  const client = input.modelClient;
  if (!client) return {};
  let defaultModel: Promise<string | null> | undefined;
  return {
    invokeModel: async (request) => {
      const result = await client.decide({
        ...request,
        requestContext: input.requestContext(),
        ...(input.trace ? { trace: input.trace } : {}),
      });
      if (result.traceSpans && result.traceSpans.length > 0) {
        input.onTraceSpans?.(result.traceSpans);
      }
      return result.content;
    },
    resolveDefaultModel: () => {
      defaultModel ??= client.resolveDefaultDecisionModel(input.requestContext()).catch(() => null);
      return defaultModel;
    },
  };
}
