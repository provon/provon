import type { OTelLogRecord, OTelMetricPoint, OTelSpan } from '@provon/telemetry-schema';
import type { PreparedSpanWrite } from '@provon/observability/trace/store';
import {
  hash,
  stableIds,
  stableSpanRowId,
  stableStringify,
} from '@provon/observability/telemetry-identity';
import type { TelemetryAppendOptions } from '@provon/observability/telemetry-append';
import { jsonBlobBody } from '@provon/observability/blob-body';
import { eventDateFromMs, preview, truncate, type EventDateString } from '../duckdb/sql.js';

const PREVIEW_MAX_CHARS = 2_000;

export const LOG_COLUMNS = [
  'project_id',
  'id',
  'trace_id',
  'span_id',
  'event_date',
  'time_ms',
  'observed_time_ms',
  'severity_text',
  'scope_name',
  'event_name',
  'body_preview',
  'ingested_at',
] as const;

export const METRIC_COLUMNS = [
  'project_id',
  'id',
  'metric_name',
  'description',
  'unit',
  'type',
  'event_date',
  'start_time_ms',
  'time_ms',
  'scope_name',
  'value',
  'count',
  'sum',
  'min',
  'max',
  'ingested_at',
] as const;

/** Events are authoritative in events_json; omit them and derived projections from the optional payload. */
function otelStandardSpanPayload(span: OTelSpan): Omit<OTelSpan, 'gen_ai' | 'user' | 'events'> {
  const { gen_ai: _genAI, user: _user, events: _events, ...payload } = span;
  return payload;
}

export function telemetrySpanRow(
  projectId: string,
  input: PreparedSpanWrite,
  now: number,
  options: { retainPayload?: boolean } = {},
): Record<string, unknown> {
  const id = stableSpanRowId(input.enrichedSpan);
  const eventDate = eventDateFromMs(input.enrichedSpan.start_ms);
  const s = input.enrichedSpan;
  const g = s.gen_ai;
  const c = g?.cost;
  const retainPayload = options.retainPayload ?? true;
  const environment = firstStringAttr(s.attributes, ['environment']);
  const serviceName =
    firstStringAttr(s.attributes, ['service.name']) ??
    firstStringAttr(s.resource_attributes, ['service.name']);
  const serviceVersion =
    firstStringAttr(s.attributes, ['service.version']) ??
    firstStringAttr(s.resource_attributes, ['service.version']);
  const deploymentEnvironment =
    firstStringAttr(s.attributes, ['deployment.environment.name', 'deployment.environment']) ??
    firstStringAttr(s.resource_attributes, [
      'deployment.environment.name',
      'deployment.environment',
    ]);
  return {
    project_id: projectId,
    id,
    trace_id: s.trace_id,
    span_id: s.span_id,
    parent_span_id: s.parent_span_id,
    is_root_span: !s.parent_span_id,
    name: s.name,
    kind: s.kind,
    event_date: eventDate,
    start_ms: s.start_ms,
    end_ms: s.end_ms,
    status: s.status,
    user_id: s.user?.id ?? null,
    user_hash: s.user?.hash ?? null,
    conversation_id: s.conversation_id ?? g?.conversation_id ?? null,
    task_id:
      firstStringAttr(s.attributes, ['provon.task.id']) ??
      firstStringAttr(s.resource_attributes, ['provon.task.id']),
    task_run_id:
      firstStringAttr(s.attributes, ['provon.task.run.id']) ??
      firstStringAttr(s.resource_attributes, ['provon.task.run.id']),
    environment,
    service_name: serviceName,
    service_version: serviceVersion,
    deployment_environment: deploymentEnvironment,
    scope_name: s.scope_name ?? null,
    span_type: g?.span_type ?? null,
    operation_name: g?.operation_name ?? null,
    provider_name: g?.provider_name ?? null,
    request_model: g?.request.model ?? null,
    response_model: g?.response.model ?? null,
    agent_id: g?.agent.id ?? null,
    agent_name: g?.agent.name ?? null,
    workflow_name: g?.workflow.name ?? null,
    tool_name: g?.tool.name ?? null,
    tool_type: g?.tool.type ?? null,
    data_source_id: g?.retrieval.data_source_id ?? null,
    output_type: g?.output_type ?? null,
    server_address: g?.server.address ?? null,
    response_id: g?.response.id ?? null,
    stream: g?.request.stream ?? null,
    error_type: g?.error_type ?? null,
    input_tokens: g?.usage.input_tokens ?? null,
    output_tokens: g?.usage.output_tokens ?? null,
    reasoning_output_tokens: g?.usage.reasoning_output_tokens ?? null,
    cache_creation_input_tokens: g?.usage.cache_creation_input_tokens ?? null,
    cache_read_input_tokens: g?.usage.cache_read_input_tokens ?? null,
    input_cost_usd: c?.input_cost_usd ?? null,
    output_cost_usd: c?.output_cost_usd ?? null,
    reasoning_output_cost_usd: c?.reasoning_output_cost_usd ?? null,
    cache_creation_input_cost_usd: c?.cache_creation_input_cost_usd ?? null,
    cache_read_input_cost_usd: c?.cache_read_input_cost_usd ?? null,
    total_cost_usd: c?.total_cost_usd ?? null,
    matched_model_name: c?.matched_model_name ?? null,
    pricing_source: c?.pricing_source ?? null,
    input_preview: previewFromValues(
      'user',
      g?.content.input_messages,
      s.attributes['gen_ai.prompt'],
      s.attributes['input'],
    ),
    output_preview: previewFromValues(
      'assistant',
      g?.content.output_messages,
      s.attributes['gen_ai.completion'],
      s.attributes['output'],
    ),
    events_json: JSON.stringify(s.events),
    raw_span_json: retainPayload ? jsonBlobBody(otelStandardSpanPayload(input.sourceSpan)) : null,
    cost_metadata_json: retainPayload
      ? JSON.stringify({
          cost_details: c?.cost_details ?? {},
          model_price_id: c?.model_price_id ?? null,
          pricing_tier_id: c?.pricing_tier_id ?? null,
          pricing_tier_name: c?.pricing_tier_name ?? null,
        })
      : null,
    ingested_at: now,
  };
}

export function telemetryLogRowsForBatch(
  projectId: string,
  logs: readonly OTelLogRecord[],
  now: number,
  options?: TelemetryAppendOptions,
): Record<string, unknown>[] {
  return [...telemetryLogRowsForBatchIterable(projectId, logs, now, options)];
}

export function* telemetryLogRowsForBatchIterable(
  projectId: string,
  logs: readonly OTelLogRecord[],
  now: number,
  options?: TelemetryAppendOptions,
): Generator<Record<string, unknown>> {
  const ids = appendScopedStableIds('log', logs, options);
  for (let index = 0; index < logs.length; index += 1) {
    yield telemetryLogProjectedRow(projectId, logs[index]!, ids[index]!, now);
  }
}

export function telemetryLogProjectedRow(
  projectId: string,
  log: OTelLogRecord,
  id: string,
  now: number,
  eventDate: EventDateString = eventDateFromMs(log.time_ms),
): Record<string, unknown> {
  return {
    project_id: projectId,
    id,
    trace_id: log.trace_id,
    span_id: log.span_id,
    event_date: eventDate,
    time_ms: log.time_ms,
    observed_time_ms: log.observed_time_ms,
    severity_text: log.severity_text,
    scope_name: log.scope_name,
    event_name: log.event_name,
    body_preview: preview(log.body, PREVIEW_MAX_CHARS),
    ingested_at: now,
  };
}

export function telemetryMetricRowsForBatch(
  projectId: string,
  metrics: readonly OTelMetricPoint[],
  now: number,
  options?: TelemetryAppendOptions,
): Record<string, unknown>[] {
  return [...telemetryMetricRowsForBatchIterable(projectId, metrics, now, options)];
}

export function* telemetryMetricRowsForBatchIterable(
  projectId: string,
  metrics: readonly OTelMetricPoint[],
  now: number,
  options?: TelemetryAppendOptions,
): Generator<Record<string, unknown>> {
  const ids = appendScopedStableIds('metric', metrics, options);
  for (let index = 0; index < metrics.length; index += 1) {
    yield telemetryMetricProjectedRow(projectId, metrics[index]!, ids[index]!, now);
  }
}

export function telemetryMetricProjectedRow(
  projectId: string,
  metric: OTelMetricPoint,
  id: string,
  now: number,
  eventDate: EventDateString = eventDateFromMs(metric.time_ms),
): Record<string, unknown> {
  return {
    project_id: projectId,
    id,
    metric_name: metric.metric_name,
    description: metric.description,
    unit: metric.unit,
    type: metric.type,
    event_date: eventDate,
    start_time_ms: metric.start_time_ms,
    time_ms: metric.time_ms,
    scope_name: metric.scope_name,
    value: 'value' in metric ? metric.value : null,
    count: 'count' in metric ? metric.count : null,
    sum: 'sum' in metric ? metric.sum : null,
    min: 'min' in metric ? metric.min : null,
    max: 'max' in metric ? metric.max : null,
    ingested_at: now,
  };
}

function firstStringAttr(
  attributes: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function previewFromValues(role: 'user' | 'assistant', ...values: unknown[]): string | null {
  const value = values.find((v) => v !== undefined && v !== null && v !== '');
  if (value === undefined) return null;
  const text =
    messageTextForRole(value, role) ?? (typeof value === 'string' ? value : JSON.stringify(value));
  return truncate(text, PREVIEW_MAX_CHARS);
}

function messageTextForRole(value: unknown, role: 'user' | 'assistant'): string | null {
  if (!Array.isArray(value)) return null;
  const messages = value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .filter((item) => item.role === role)
    .map(messageText)
    .filter(Boolean);
  return messages.length > 0 ? messages.join('\n') : null;
}

function messageText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(contentText).filter(Boolean).join('\n');
  const parts = message.parts;
  if (Array.isArray(parts)) return parts.map(contentText).filter(Boolean).join('\n');
  const text = message.text;
  return typeof text === 'string' ? text : '';
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  if (typeof record.text === 'string') return record.text;
  return typeof record.content === 'string' ? record.content : '';
}

function appendScopedStableIds(
  prefix: string,
  values: readonly unknown[],
  options: TelemetryAppendOptions | undefined,
): string[] {
  const sources = options?.sources;
  if (!sources || sources.length === 0) return stableIds(prefix, values);

  const ids: string[] = [];
  let valueIndex = 0;
  for (const source of sources) {
    for (let offset = 0; offset < source.recordCount && valueIndex < values.length; offset += 1) {
      const recordIndex = source.firstRecordIndex + offset;
      ids.push(
        `${prefix}:${hash(
          `${source.idempotencyKey}:${recordIndex}:${stableStringify(values[valueIndex])}`,
        )}`,
      );
      valueIndex += 1;
    }
  }
  if (ids.length !== values.length) return stableIds(prefix, values);
  return ids;
}
