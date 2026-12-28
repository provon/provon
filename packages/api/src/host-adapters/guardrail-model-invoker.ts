import type { RequestContext } from '@provon/auth/request-context';
import type { InvokeGuardrailModel } from '@provon/guardrails/model-call';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayModelClient, GatewayModelTraceContext } from './gateway-model-client.js';

export interface GuardrailModelCapabilities {
  invokeModel?: InvokeGuardrailModel;
}

/**
 * Adapts the Gateway checker port into the guardrail model capabilities.
 * Model-backed rules pass a concrete route or Auto Router (`auto`); the
 * gateway routes text models through chat and decision-only models through
 * typed decisions. There is no project-level default checker model to resolve.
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
  };
}
