import { type AttributeValue, type OTelSpan } from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import {
  callerContextAttributes,
  contextStringAttribute,
  type GatewayContextAttributes,
} from '../request/context.js';
import { gatewayOperationNameForPath } from '../providers/endpoints.js';
import type { GatewayErrorClassification } from '../attempt/error-classification.js';
import type { GatewayAttempt, GatewayPreparedRequest } from '../attempt/types.js';

export function attemptSpan(input: {
  attempt: GatewayAttempt;
  prepared: GatewayPreparedRequest;
  traceId: string;
  parentSpanId: string;
  spanId: string;
  startedAtMs: number;
  endedAtMs: number;
  status: number;
  method: string;
  errorType: string | null;
  errorClassification?: GatewayErrorClassification | null;
  errorMessage?: string;
  retryCount?: number;
  contextAttributes?: GatewayContextAttributes;
}): OTelSpan {
  const operationName = inferOperationName(input.attempt.path);
  const classification = input.errorClassification;
  const server = serverFromUrl(input.prepared.url);
  const attributes = compactAttributes({
    // Caller context first: the call's own GenAI semantics are measured below and
    // must win if a caller ever supplies a colliding key.
    ...callerContextAttributes(input.contextAttributes),
    'gen_ai.operation.name': operationName,
    'gen_ai.provider.name': input.attempt.provider,
    'gen_ai.request.model': input.attempt.upstreamModel,
    'gateway.requested_model': input.attempt.requestedModel,
    'gateway.model.id': input.attempt.gatewayModel,
    'gateway.upstream.model.id': input.attempt.upstreamModel,
    'gateway.model_binding.id': input.attempt.upstream.modelBinding?.id,
    'gateway.target.id': input.attempt.upstream.target?.id ?? input.attempt.upstream.targetId,
    'gateway.target.name': input.attempt.upstream.target?.displayName ?? null,
    'gateway.target.provider': input.attempt.upstream.target?.provider ?? input.attempt.provider,
    'gateway.target.enabled': input.attempt.upstream.target?.enabled ?? null,
    'gateway.target.priority': input.attempt.upstream.target?.priority ?? null,
    'gateway.credential.id': input.attempt.upstream.credential?.id ?? null,
    'gateway.credential.fingerprint': input.attempt.upstream.credential?.fingerprint ?? null,
    'gateway.credential.enabled': input.attempt.upstream.credential?.enabled ?? null,
    'gateway.credential.priority': input.attempt.upstream.credential?.priority ?? null,
    'gateway.routing.fallback.index': input.attempt.index,
    'gateway.routing.source': input.attempt.source,
    'http.request.method': input.method,
    'http.request.body.size': utf8Size(input.prepared.bodyText),
    'http.request.resend_count': input.retryCount,
    'http.response.status_code': input.status,
    'server.address': server?.address ?? null,
    'server.port': server?.port ?? null,
    'url.full': input.prepared.url,
    'url.path': pathFromUrl(input.prepared.url),
    'error.type': input.errorType,
    'gateway.error.category': classification?.category ?? null,
    'gateway.error.source': classification?.source ?? null,
    'gateway.error.scope': classification?.targetScope ?? null,
    'gateway.error.retryable': classification?.retryable ?? null,
    'gateway.error.fallback': classification?.fallback ?? null,
    'gateway.error.provider_code': classification?.providerCode ?? null,
    'gateway.error.provider_type': classification?.providerType ?? null,
    'gateway.error.confidence': classification?.confidence ?? null,
  });
  return normalizeTelemetrySpan({
    user_id: null,
    conversation_id: contextStringAttribute(input.contextAttributes, 'gen_ai.conversation.id'),
    trace_id: input.traceId,
    span_id: input.spanId,
    parent_span_id: input.parentSpanId,
    name: genAISpanName(operationName, input.attempt.upstreamModel),
    kind: 'CLIENT',
    start_ms: input.startedAtMs,
    end_ms: input.endedAtMs,
    status: input.errorType || input.status >= 400 ? 'ERROR' : 'OK',
    attributes,
    events: [],
  });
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

function genAISpanName(operationName: string, model: string | null | undefined): string {
  return model ? `${operationName} ${model}` : operationName;
}

function serverFromUrl(raw: string): { address: string; port: number } | null {
  try {
    const url = new URL(raw);
    const defaultPort = url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : null;
    const port = url.port ? Number(url.port) : defaultPort;
    return port === null || !Number.isSafeInteger(port) ? null : { address: url.hostname, port };
  } catch {
    return null;
  }
}

function pathFromUrl(raw: string): string | null {
  try {
    return new URL(raw).pathname;
  } catch {
    return null;
  }
}

function utf8Size(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
