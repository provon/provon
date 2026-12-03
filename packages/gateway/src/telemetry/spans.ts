import {
  type AttributeValue,
  type GenAIUsage,
  type OTelSpan,
  type OTelSpanInput,
} from '@provon/telemetry-schema';
import { traceAttachmentContent } from '@provon/observability/trace/attachments';
import {
  createNormalizedTelemetryEnvelope,
  NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
  type NormalizedTelemetryEnvelope,
  type TelemetryEventId,
  type TelemetryPayloadDescriptor,
} from '@provon/observability/telemetry-envelope';
import { callerContextAttributes, contextStringAttribute } from '../request/context.js';
import { gatewayOperationNameForPath } from '../providers/endpoints.js';
import {
  guardrailAttributes,
  guardrailEvents,
  guardrailCheckEvents,
} from '@provon/guardrails/telemetry';
import type { GatewayGuardrailParallelChecksSummary, GatewayTelemetryInput } from './types.js';
import type { GatewayUsage } from '../usage/types.js';

type GatewayTraceEnvelope = NormalizedTelemetryEnvelope;

export interface GatewayNormalizedTraceTelemetry {
  readonly spans: readonly OTelSpan[];
  readonly envelopes: readonly GatewayTraceEnvelope[];
  readonly eventIds: readonly TelemetryEventId[];
}

export interface GatewayNormalizedTraceTelemetryInput {
  readonly projectId: string;
  readonly requestId: string;
  readonly spans: readonly OTelSpan[];
}

/**
 * Builds pre-normalization inputs because captured bodies and GenAI content may
 * exceed OTel attribute limits until the persistence adapter externalizes them.
 * The SERVER span describes the Gateway request; GenAI semantics belong to the
 * outbound CLIENT spans, with the terminal attempt completed after its body ends.
 *
 * When the trace spans more than one request, the tree is rooted by a
 * gateway-synthesized span that parents each request's SERVER span.
 */
export function gatewayTraceSpanInputs(
  input: GatewayTelemetryInput,
  attemptSpans: OTelSpan[] = [],
): OTelSpanInput[] {
  const guardEvents = [
    ...guardrailCheckEvents(input.request.guardrailChecks ?? []),
    ...guardrailEvents(input.request.guardrailDecisions, input.endedAtMs),
  ];
  const terminalAttemptSpanId = attemptSpans.at(-1)?.span_id ?? null;
  const traceRootSpanId = input.request.traceRootSpanId ?? null;
  const conversationId = contextStringAttribute(
    input.request.contextAttributes,
    'gen_ai.conversation.id',
  );
  return [
    ...(traceRootSpanId ? [gatewayTraceRootSpanInput(input, traceRootSpanId)] : []),
    {
      user_id: null,
      conversation_id: conversationId,
      trace_id: input.request.traceId,
      span_id: input.request.id,
      parent_span_id: traceRootSpanId,
      name: `${input.request.method} ${publicGatewayRoute(input.request.path)}`,
      kind: 'SERVER',
      start_ms: input.startedAtMs,
      end_ms: input.endedAtMs,
      status: input.response.status >= 400 ? 'ERROR' : 'OK',
      attributes: gatewayServerAttributes(input),
      events: guardEvents,
    },
    ...attemptSpans.map((span) =>
      gatewayClientOperationSpanInput(input, span, span.span_id === terminalAttemptSpanId),
    ),
  ];
}

/**
 * The span that roots a trace covering several requests.
 *
 * Every request in the trace re-emits it, and storage keys span rows by
 * `(trace_id, span_id)`, so each emission overwrites the previous one rather
 * than adding a row. A stateless gateway cannot know when the trace began, so
 * the surviving row carries the window of whichever request was written last,
 * not the union of the trace. Trace-level start, end and duration therefore stay
 * sourced from the aggregate over all spans — `trace_summaries` takes
 * `min(start_ms)` / `max(end_ms)`, and the detail view derives its timeline
 * bounds the same way — never from this span's own window.
 *
 * It carries no request-specific attribute. Status stays UNSET because one
 * failed request does not make the enclosing conversation failed, and each
 * request's SERVER span already carries its own status.
 */
function gatewayTraceRootSpanInput(
  input: GatewayTelemetryInput,
  traceRootSpanId: string,
): OTelSpanInput {
  return {
    user_id: null,
    conversation_id: contextStringAttribute(
      input.request.contextAttributes,
      'gen_ai.conversation.id',
    ),
    trace_id: input.request.traceId,
    span_id: traceRootSpanId,
    parent_span_id: null,
    name: input.request.traceId,
    kind: 'INTERNAL',
    start_ms: input.startedAtMs,
    end_ms: input.endedAtMs,
    status: 'UNSET',
    attributes: compactAttributes({
      ...callerContextAttributes(input.request.contextAttributes),
      'provon.trace.root': true,
      'provon.trace.root.synthesized_by': 'gateway',
    }),
    events: [],
  };
}

export function gatewayNormalizedTraceTelemetry(
  input: GatewayNormalizedTraceTelemetryInput,
): GatewayNormalizedTraceTelemetry {
  const payload = gatewayTracePayloadDescriptor(input.requestId);
  const envelopes = input.spans.map((span, index) =>
    createNormalizedTelemetryEnvelope({
      projectId: input.projectId,
      record: span,
      payload,
      sourceOrdinal: index,
    }),
  );
  return {
    spans: input.spans,
    envelopes,
    eventIds: envelopes.map((envelope) => envelope.eventId),
  };
}

export function gatewayTracePayloadDescriptor(requestId: string): TelemetryPayloadDescriptor {
  return {
    ref: { type: 'inline' },
    schemaVersion: NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION,
    source: {
      type: 'gateway',
      requestId,
    },
  };
}

function gatewayServerAttributes(input: GatewayTelemetryInput): Record<string, AttributeValue> {
  const usage = normalizedUsage(input.response.usage);
  const cost = input.cost;
  const contextUserId = contextStringAttribute(input.request.contextAttributes, 'user.id');
  const route = publicGatewayRoute(input.request.path);
  return compactAttributes({
    ...callerContextAttributes(input.request.contextAttributes),
    ...guardrailAttributes({
      mode: input.request.guardrailMode ?? 'off',
      decisions: input.request.guardrailDecisions,
    }),
    ...gatewayGuardrailParallelChecksAttributes(input.request.guardrailParallelChecks),
    'gateway.operation.name': inferOperationName(input.request.path),
    'gateway.provider.name': input.request.upstreamProvider,
    'gateway.request.model': input.request.requestModel ?? null,
    'gateway.target.id': input.request.target?.id ?? null,
    'gateway.target.name': input.request.target?.displayName ?? null,
    'gateway.target.provider': input.request.target?.provider ?? null,
    'gateway.target.enabled': input.request.target?.enabled ?? null,
    'gateway.target.priority': input.request.target?.priority ?? null,
    'gateway.credential.id': input.request.credential?.id ?? null,
    'gateway.credential.fingerprint': input.request.credential?.fingerprint ?? null,
    'gateway.credential.enabled': input.request.credential?.enabled ?? null,
    'gateway.credential.priority': input.request.credential?.priority ?? null,
    'gateway.request.stream': input.request.stream,
    'gateway.response.model': input.response.responseModel ?? null,
    'gateway.response.id': input.response.responseId ?? null,
    'gateway.response.finish_reasons': input.response.finishReasons ?? null,
    'gateway.usage.input_tokens': usage.input_tokens,
    'gateway.usage.output_tokens': usage.output_tokens,
    'gateway.usage.reasoning.output_tokens': usage.reasoning_output_tokens,
    'gateway.usage.cache_creation.input_tokens': usage.cache_creation_input_tokens,
    'gateway.usage.cache_read.input_tokens': usage.cache_read_input_tokens,
    'gateway.cost.input.usd': cost.input_cost_usd,
    'gateway.cost.output.usd': cost.output_cost_usd,
    'gateway.cost.total.usd': cost.total_cost_usd,
    'http.request.method': input.request.method,
    'http.route': route,
    'http.response.status_code': input.response.status,
    'http.request.body.size': input.request.bodySizeBytes,
    'http.response.body.size': input.response.bodySizeBytes,
    'provon.trace.request.body': input.request.bodyAttachment
      ? traceAttachmentContent({
          content: input.request.bodyAttachment.content,
          mimeType: input.request.bodyAttachment.contentType,
          source: 'request_body',
        })
      : null,
    'provon.trace.response.body': input.response.bodyAttachment
      ? traceAttachmentContent({
          content: input.response.bodyAttachment.content,
          mimeType: input.response.bodyAttachment.contentType,
          source: 'response_body',
        })
      : null,
    'url.path': route,
    'error.type': input.response.errorType ?? null,
    'gateway.error.category': input.response.errorClassification?.category ?? null,
    'gateway.error.source': input.response.errorClassification?.source ?? null,
    'gateway.error.scope': input.response.errorClassification?.targetScope ?? null,
    'gateway.error.retryable': input.response.errorClassification?.retryable ?? null,
    'gateway.error.fallback': input.response.errorClassification?.fallback ?? null,
    'gateway.error.provider_code': input.response.errorClassification?.providerCode ?? null,
    'gateway.error.provider_type': input.response.errorClassification?.providerType ?? null,
    'gateway.error.confidence': input.response.errorClassification?.confidence ?? null,
    'user.id': contextUserId ?? input.request.actorUserId ?? null,
  });
}

function gatewayGuardrailParallelChecksAttributes(
  parallelChecks: GatewayGuardrailParallelChecksSummary | null | undefined,
): Record<string, AttributeValue> {
  if (!parallelChecks) return {};
  return {
    'provon.guard.parallel.raced': parallelChecks.raced,
    'provon.guard.parallel.barrier_reason': parallelChecks.barrierReason ?? null,
    'provon.guard.parallel.fail_open': parallelChecks.failOpen,
  };
}

function gatewayClientOperationSpanInput(
  input: GatewayTelemetryInput,
  span: OTelSpan,
  terminal: boolean,
): OTelSpanInput {
  const attributes = compactAttributes({
    ...span.attributes,
    ...gatewayClientRequestAttributes(input),
    ...(terminal ? gatewayClientResponseAttributes(input, span) : {}),
  });
  return {
    ...span,
    conversation_id: contextStringAttribute(
      input.request.contextAttributes,
      'gen_ai.conversation.id',
    ),
    end_ms: terminal ? Math.max(span.end_ms, input.endedAtMs) : span.end_ms,
    attributes,
    // The attempt was normalized before its final response was available.
    // Re-project GenAI semantics from the completed attribute set.
    gen_ai: null,
  };
}

function gatewayClientRequestAttributes(
  input: GatewayTelemetryInput,
): Record<string, AttributeValue> {
  return compactAttributes({
    'gen_ai.request.stream': input.request.stream,
    'gen_ai.request.choice.count': input.request.genAI?.choiceCount ?? null,
    'gen_ai.request.seed': input.request.genAI?.seed ?? null,
    'gen_ai.request.frequency_penalty': input.request.genAI?.frequencyPenalty ?? null,
    'gen_ai.request.max_tokens': input.request.genAI?.maxTokens ?? null,
    'gen_ai.request.presence_penalty': input.request.genAI?.presencePenalty ?? null,
    'gen_ai.request.stop_sequences': input.request.genAI?.stopSequences ?? null,
    'gen_ai.request.temperature': input.request.genAI?.temperature ?? null,
    'gen_ai.request.top_k': input.request.genAI?.topK ?? null,
    'gen_ai.request.top_p': input.request.genAI?.topP ?? null,
    'gen_ai.request.encoding_formats': input.request.genAI?.encodingFormats ?? null,
    'gen_ai.input.messages': input.request.genAI?.inputMessages ?? null,
    'gen_ai.system_instructions': input.request.genAI?.systemInstructions ?? null,
    'gen_ai.tool.definitions': input.request.genAI?.toolDefinitions ?? null,
  });
}

function gatewayClientResponseAttributes(
  input: GatewayTelemetryInput,
  span: OTelSpan,
): Record<string, AttributeValue> {
  const usage = normalizedUsage(input.response.usage);
  const cost = input.cost;
  const firstChunkAtMs =
    input.response.ttftMs === null || input.response.ttftMs === undefined
      ? null
      : input.startedAtMs + input.response.ttftMs;
  const timeToFirstChunkSeconds =
    firstChunkAtMs === null ? null : Math.max(0, firstChunkAtMs - span.start_ms) / 1_000;
  return compactAttributes({
    'gen_ai.response.model': input.response.responseModel ?? null,
    'gen_ai.response.id': input.response.responseId ?? null,
    'gen_ai.response.finish_reasons': input.response.finishReasons ?? null,
    'gen_ai.response.time_to_first_chunk': timeToFirstChunkSeconds,
    'gen_ai.output.messages': input.response.genAI?.outputMessages ?? null,
    'gen_ai.usage.input_tokens': usage.input_tokens,
    'gen_ai.usage.output_tokens': usage.output_tokens,
    'gen_ai.usage.reasoning.output_tokens': usage.reasoning_output_tokens,
    'gen_ai.usage.cache_creation.input_tokens': usage.cache_creation_input_tokens,
    'gen_ai.usage.cache_read.input_tokens': usage.cache_read_input_tokens,
    'gen_ai.cost.input.usd': cost.input_cost_usd,
    'gen_ai.cost.output.usd': cost.output_cost_usd,
    'gen_ai.cost.total.usd': cost.total_cost_usd,
    'gen_ai.cost.model_price_id': cost.model_price_id,
    'gen_ai.cost.matched_model_name': cost.matched_model_name,
    'gen_ai.cost.pricing_tier_id': cost.pricing_tier_id,
    'gen_ai.cost.pricing_tier_name': cost.pricing_tier_name,
    'gen_ai.cost.pricing_source': cost.pricing_source,
    'http.response.body.size': input.response.bodySizeBytes,
  });
}

function normalizedUsage(usage: GatewayUsage | undefined): GenAIUsage {
  return {
    input_tokens: usage?.inputTokens ?? null,
    output_tokens: usage?.outputTokens ?? null,
    reasoning_output_tokens: usage?.reasoningOutputTokens ?? null,
    cache_creation_input_tokens: usage?.cacheCreationInputTokens ?? null,
    cache_read_input_tokens: usage?.cacheReadInputTokens ?? null,
  };
}

function compactAttributes(
  input: Record<string, AttributeValue | null | undefined>,
): Record<string, AttributeValue> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== null && value !== undefined),
  ) as Record<string, AttributeValue>;
}

function inferOperationName(path: string): string {
  return gatewayOperationNameForPath(path);
}

function publicGatewayRoute(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `/v1${normalized}`;
}
