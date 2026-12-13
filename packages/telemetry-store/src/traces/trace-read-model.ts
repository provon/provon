import { readSpanEvents } from './events.js';
import type { GenAICost, GenAISpanSemantics, OTelSpan, OTelUser } from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import type { TraceOverviewSummary, TraceSpanSummary } from '@provon/observability/trace/store';
import {
  nullableNumber,
  nullableString,
  safeJson,
  stringArray as stringValues,
} from '../duckdb/sql.js';

export interface SpanRow {
  project_id: string;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: string;
  start_ms: number | string;
  end_ms: number | string;
  status: string;
  events_json: string | null;
  raw_span_json: string | null;
  user_id: string | null;
  conversation_id: string | null;
  input_cost_usd: number | string | null;
  output_cost_usd: number | string | null;
  reasoning_output_cost_usd: number | string | null;
  cache_creation_input_cost_usd: number | string | null;
  cache_read_input_cost_usd: number | string | null;
  total_cost_usd: number | string | null;
  cost_metadata_json: string | null;
  matched_model_name: string | null;
  pricing_source: string | null;
}

export interface TraceSpanProjectionRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: string;
  start_ms: number;
  end_ms: number;
  status: string;
  user_id: string | null;
  conversation_id: string | null;
  environment: string | null;
  span_type: string | null;
  provider_name: string | null;
  request_model: string | null;
  response_model: string | null;
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  reasoning_output_tokens: number | string | null;
  cache_creation_input_tokens: number | string | null;
  cache_read_input_tokens: number | string | null;
  input_cost_usd: number | string | null;
  output_cost_usd: number | string | null;
  reasoning_output_cost_usd: number | string | null;
  cache_creation_input_cost_usd: number | string | null;
  cache_read_input_cost_usd: number | string | null;
  total_cost_usd: number | string | null;
}

/**
 * Trace-level input/output previews elected once by the shared SQL anchor in
 * trace-summary-selection-sql. Both the materialized summary and the live
 * no-summary fallback consume this value instead of re-deriving it from a
 * possibly paginated span window.
 */
export interface TraceIoPreviewAnchor {
  inputPreview: string | null;
  outputPreview: string | null;
}

export interface SpanProjectionListRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: string;
  start_ms: number;
  end_ms: number;
  status: string;
  user_id: string | null;
  user_hash: string | null;
  conversation_id: string | null;
  scope_name: string | null;
  span_type: string | null;
  operation_name: string | null;
  provider_name: string | null;
  request_model: string | null;
  response_model: string | null;
  agent_id: string | null;
  agent_name: string | null;
  workflow_name: string | null;
  tool_name: string | null;
  tool_type: string | null;
  data_source_id: string | null;
  output_type: string | null;
  server_address: string | null;
  response_id: string | null;
  stream: boolean | number | string | null;
  error_type: string | null;
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  reasoning_output_tokens: number | string | null;
  cache_creation_input_tokens: number | string | null;
  cache_read_input_tokens: number | string | null;
  input_cost_usd: number | string | null;
  output_cost_usd: number | string | null;
  reasoning_output_cost_usd: number | string | null;
  cache_creation_input_cost_usd: number | string | null;
  cache_read_input_cost_usd: number | string | null;
  total_cost_usd: number | string | null;
  matched_model_name: string | null;
  events_json: string | null;
  pricing_source: string | null;
}

export interface TraceOverviewAggregateRow {
  span_count: number | string;
  error_span_count: number | string | null;
  start_ms: number | string | null;
  end_ms: number | string | null;
  total_cost_usd: number | string | null;
}

export interface TraceSummaryRow {
  trace_id: string;
  event_date: string | null;
  root_span_id: string | null;
  root_span_name: string | null;
  started_at: number | string;
  finished_at: number | string | null;
  duration_ms: number | string | null;
  span_count: number | string;
  error_span_count: number | string;
  total_cost_usd: number | string | null;
  environments: unknown;
  types: unknown;
  models: unknown;
  providers: unknown;
  user_id: string | null;
  conversation_id: string | null;
  input_preview: string | null;
  output_preview: string | null;
}

interface TraceSpanCursor {
  startMs: number;
  spanId: string;
}

export function spanFromRow(row: SpanRow): OTelSpan {
  const sourceSpan = safeJson(row.raw_span_json, {}) as Partial<OTelSpan>;
  const span = normalizeTelemetrySpan({
    ...sourceSpan,
    user_id: nullableString(row.user_id),
    conversation_id: nullableString(row.conversation_id),
    trace_id: String(row.trace_id),
    span_id: String(row.span_id),
    parent_span_id: nullableString(row.parent_span_id),
    name: String(row.name),
    kind: String(row.kind ?? 'INTERNAL') as OTelSpan['kind'],
    start_ms: Number(row.start_ms),
    end_ms: Number(row.end_ms),
    status: String(row.status ?? 'UNSET') as OTelSpan['status'],
    attributes: sourceSpan.attributes ?? {},
    resource_attributes: sourceSpan.resource_attributes ?? {},
    scope_name: sourceSpan.scope_name ?? null,
    events: readSpanEvents(row.events_json),
  });
  if (!span.gen_ai) return span;
  return {
    ...span,
    gen_ai: {
      ...span.gen_ai,
      cost: costFromRow(row),
    },
  };
}

export function spanFromProjectionRow(row: SpanProjectionListRow): OTelSpan {
  const user = userFromProjectionRow(row);
  const genAI = genAIFromProjectionRow(row);
  return {
    user_id: nullableString(row.user_id),
    conversation_id: nullableString(row.conversation_id),
    trace_id: String(row.trace_id),
    span_id: String(row.span_id),
    parent_span_id: nullableString(row.parent_span_id),
    name: String(row.name),
    kind: String(row.kind ?? 'INTERNAL') as OTelSpan['kind'],
    start_ms: Number(row.start_ms),
    end_ms: Number(row.end_ms),
    status: String(row.status ?? 'UNSET') as OTelSpan['status'],
    attributes: {},
    resource_attributes: {},
    scope_name: nullableString(row.scope_name),
    events: readSpanEvents(row.events_json),
    user,
    gen_ai: genAI,
  };
}

/**
 * Row shape for the `outline` payload tier: every indexed hot column plus the
 * raw span JSON, which SQL retains only for GenAI-semantic spans.
 */
export type SpanOutlineRow = SpanProjectionListRow &
  Pick<SpanRow, 'project_id' | 'raw_span_json' | 'cost_metadata_json'>;

/**
 * Decode one row at the `outline` payload tier. Semantic spans (which retain
 * their raw JSON) hydrate full attributes and GenAI content so bounded
 * outlines can be projected from them; every other span is reconstructed from
 * hot columns alone, exactly like the payload-less span list.
 */
export function spanFromOutlineRow(row: SpanOutlineRow): OTelSpan {
  return row.raw_span_json ? spanFromRow(row) : spanFromProjectionRow(row);
}

export function traceOverviewSummaryFromRows(
  traceId: string,
  rows: readonly TraceSpanProjectionRow[],
  aggregate: TraceOverviewAggregateRow | null = null,
  ioAnchor: TraceIoPreviewAnchor = { inputPreview: null, outputPreview: null },
): TraceOverviewSummary | null {
  if (rows.length === 0) return null;
  const root = rootProjectionRow(rows) ?? rows[0]!;
  const startMs =
    nullableNumber(aggregate?.start_ms) ??
    Math.min(
      Math.min(...rows.map((row) => Number(row.start_ms))),
      Math.min(...rows.map((row) => Number(row.end_ms))),
    );
  const endMs =
    nullableNumber(aggregate?.end_ms) ??
    Math.max(
      Math.max(...rows.map((row) => Number(row.start_ms))),
      Math.max(...rows.map((row) => Number(row.end_ms))),
    );
  const totalCostUsd =
    nullableNumber(aggregate?.total_cost_usd) ??
    sumNullableNumbers(rows.map((row) => row.total_cost_usd));

  return {
    traceId,
    rootSpanId: String(root.span_id),
    rootSpanName: String(root.name),
    startMs,
    endMs,
    durationMs: Math.max(0, endMs - startMs),
    spanCount: nullableNumber(aggregate?.span_count) ?? rows.length,
    errorSpanCount:
      nullableNumber(aggregate?.error_span_count) ??
      rows.filter((row) => isErrorStatus(row.status)).length,
    totalCostUsd,
    environment: nullableString(root.environment),
    modelId: firstNonEmpty(rows.flatMap((row) => [row.response_model, row.request_model])),
    providerName: firstNonEmpty(rows.map((row) => row.provider_name)),
    spanType: firstNonEmpty(rows.map((row) => row.span_type)) ?? nullableString(root.kind),
    userId: firstNonEmpty(rows.map((row) => row.user_id)),
    conversationId: firstNonEmpty(rows.map((row) => row.conversation_id)),
    inputPreview: ioAnchor.inputPreview,
    outputPreview: ioAnchor.outputPreview,
  };
}

export function traceOverviewSummaryFromSummaryRow(row: TraceSummaryRow): TraceOverviewSummary {
  const startMs = nullableNumber(row.started_at) ?? 0;
  const endMs = nullableNumber(row.finished_at) ?? startMs;
  const durationMs = nullableNumber(row.duration_ms) ?? Math.max(0, endMs - startMs);
  return {
    traceId: String(row.trace_id),
    rootSpanId: nullableString(row.root_span_id),
    rootSpanName: nullableString(row.root_span_name),
    startMs,
    endMs,
    durationMs,
    spanCount: nullableNumber(row.span_count) ?? 0,
    errorSpanCount: nullableNumber(row.error_span_count) ?? 0,
    totalCostUsd: nullableNumber(row.total_cost_usd),
    environment: firstNonEmpty(stringValues(row.environments)),
    modelId: firstNonEmpty(stringValues(row.models)),
    providerName: firstNonEmpty(stringValues(row.providers)),
    spanType: firstNonEmpty(stringValues(row.types)),
    userId: nullableString(row.user_id),
    conversationId: nullableString(row.conversation_id),
    inputPreview: nullableString(row.input_preview),
    outputPreview: nullableString(row.output_preview),
  };
}

export function normalizeTraceSpanLimit(value: number | undefined): number | null {
  if (value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

export function traceSpanCursorFromRows(rows: readonly TraceSpanProjectionRow[]): string | null {
  const row = rows.at(-1);
  if (!row) return null;
  return encodeTraceSpanCursor({ startMs: Number(row.start_ms), spanId: String(row.span_id) });
}

export function decodeTraceSpanCursor(value: string | null | undefined): TraceSpanCursor | null {
  if (!value) return null;
  const separator = value.indexOf('\t');
  if (separator <= 0) return null;
  const startMs = Number(value.slice(0, separator));
  const spanId = value.slice(separator + 1);
  if (!Number.isFinite(startMs) || spanId.length === 0) return null;
  return { startMs: Math.floor(startMs), spanId };
}

export function traceSpanSummariesFromRows(
  rows: readonly TraceSpanProjectionRow[],
): TraceSpanSummary[] {
  return rows.map((row) => {
    const spanId = String(row.span_id);
    return {
      traceId: String(row.trace_id),
      spanId,
      parentSpanId: nullableString(row.parent_span_id),
      name: String(row.name),
      kind: String(row.kind ?? 'INTERNAL') as OTelSpan['kind'],
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      status: String(row.status ?? 'UNSET') as OTelSpan['status'],
      inputCostUsd: nullableNumber(row.input_cost_usd),
      outputCostUsd: nullableNumber(row.output_cost_usd),
      reasoningOutputCostUsd: nullableNumber(row.reasoning_output_cost_usd),
      cacheCreationInputCostUsd: nullableNumber(row.cache_creation_input_cost_usd),
      cacheReadInputCostUsd: nullableNumber(row.cache_read_input_cost_usd),
      totalCostUsd: nullableNumber(row.total_cost_usd),
      inputTokens: nullableInteger(row.input_tokens),
      outputTokens: nullableInteger(row.output_tokens),
      reasoningOutputTokens: nullableInteger(row.reasoning_output_tokens),
      cacheCreationInputTokens: nullableInteger(row.cache_creation_input_tokens),
      cacheReadInputTokens: nullableInteger(row.cache_read_input_tokens),
      environment: nullableString(row.environment),
      modelId: firstNonEmpty([row.response_model, row.request_model]),
      providerName: nullableString(row.provider_name),
      spanType: nullableString(row.span_type),
      userId: nullableString(row.user_id),
      conversationId: nullableString(row.conversation_id),
    };
  });
}

function userFromProjectionRow(row: SpanProjectionListRow): OTelUser | null {
  const id = nullableString(row.user_id);
  const hash = nullableString(row.user_hash);
  if (!id && !hash) return null;
  return {
    id,
    email: null,
    full_name: null,
    hash,
    name: null,
    roles: null,
  };
}

function genAIFromProjectionRow(row: SpanProjectionListRow): GenAISpanSemantics | null {
  const spanType = nullableString(row.span_type);
  const hasGenAIProjection = [
    spanType,
    row.operation_name,
    row.provider_name,
    row.request_model,
    row.response_model,
    row.agent_id,
    row.agent_name,
    row.workflow_name,
    row.tool_name,
    row.tool_type,
    row.data_source_id,
    row.output_type,
    row.server_address,
    row.response_id,
    row.error_type,
    row.input_tokens,
    row.output_tokens,
    row.reasoning_output_tokens,
    row.cache_creation_input_tokens,
    row.cache_read_input_tokens,
    row.total_cost_usd,
  ].some((value) => value !== null && value !== undefined && value !== '');
  if (!hasGenAIProjection) return null;

  return {
    span_type: genAISpanType(spanType),
    operation_name: nullableString(row.operation_name),
    provider_name: nullableString(row.provider_name),
    error_type: nullableString(row.error_type),
    conversation_id: nullableString(row.conversation_id),
    output_type: nullableString(row.output_type),
    request: {
      choice_count: null,
      model: nullableString(row.request_model),
      seed: null,
      stream: nullableBoolean(row.stream),
      frequency_penalty: null,
      max_tokens: null,
      presence_penalty: null,
      stop_sequences: null,
      temperature: null,
      top_k: null,
      top_p: null,
      encoding_formats: null,
    },
    response: {
      finish_reasons: null,
      id: nullableString(row.response_id),
      model: nullableString(row.response_model),
      time_to_first_chunk: null,
    },
    usage: {
      cache_creation_input_tokens: nullableInteger(row.cache_creation_input_tokens),
      cache_read_input_tokens: nullableInteger(row.cache_read_input_tokens),
      input_tokens: nullableInteger(row.input_tokens),
      output_tokens: nullableInteger(row.output_tokens),
      reasoning_output_tokens: nullableInteger(row.reasoning_output_tokens),
    },
    cost: {
      input_cost_usd: nullableNumber(row.input_cost_usd),
      output_cost_usd: nullableNumber(row.output_cost_usd),
      reasoning_output_cost_usd: nullableNumber(row.reasoning_output_cost_usd),
      cache_creation_input_cost_usd: nullableNumber(row.cache_creation_input_cost_usd),
      cache_read_input_cost_usd: nullableNumber(row.cache_read_input_cost_usd),
      total_cost_usd: nullableNumber(row.total_cost_usd),
      cost_details: {},
      model_price_id: null,
      matched_model_name: nullableString(row.matched_model_name),
      pricing_tier_id: null,
      pricing_tier_name: null,
      pricing_source: pricingSource(row.pricing_source),
    },
    server: {
      address: nullableString(row.server_address),
      port: null,
    },
    embeddings: {
      dimension_count: null,
    },
    retrieval: {
      data_source_id: nullableString(row.data_source_id),
      documents: null,
      query_text: null,
    },
    tool: {
      name: nullableString(row.tool_name),
      call_id: null,
      description: null,
      type: nullableString(row.tool_type),
      call_arguments: null,
      call_result: null,
    },
    content: {
      input_messages: null,
      output_messages: null,
      system_instructions: null,
      tool_definitions: null,
    },
    agent: {
      id: nullableString(row.agent_id),
      name: nullableString(row.agent_name),
      version: null,
      description: null,
    },
    workflow: {
      name: nullableString(row.workflow_name),
    },
  };
}

function genAISpanType(value: string | null): GenAISpanSemantics['span_type'] {
  switch (value) {
    case 'embeddings':
    case 'retrieval':
    case 'execute_tool':
    case 'create_agent':
    case 'invoke_agent':
    case 'invoke_workflow':
      return value;
    default:
      return 'inference';
  }
}

function rootProjectionRow(rows: readonly TraceSpanProjectionRow[]): TraceSpanProjectionRow | null {
  const spanIds = new Set(rows.map((row) => String(row.span_id)));
  return (
    rows.find((row) => {
      const parentSpanId = nullableString(row.parent_span_id);
      return !parentSpanId || !spanIds.has(parentSpanId);
    }) ?? null
  );
}

function costFromRow(row: SpanRow): GenAICost {
  const meta = safeJson(row.cost_metadata_json ?? '{}', {}) as {
    cost_details?: Record<string, number>;
    model_price_id?: string | null;
    pricing_tier_id?: string | null;
    pricing_tier_name?: string | null;
  };
  return {
    input_cost_usd: nullableNumber(row.input_cost_usd),
    output_cost_usd: nullableNumber(row.output_cost_usd),
    reasoning_output_cost_usd: nullableNumber(row.reasoning_output_cost_usd),
    cache_creation_input_cost_usd: nullableNumber(row.cache_creation_input_cost_usd),
    cache_read_input_cost_usd: nullableNumber(row.cache_read_input_cost_usd),
    total_cost_usd: nullableNumber(row.total_cost_usd),
    cost_details: meta.cost_details ?? {},
    model_price_id: nullableString(meta.model_price_id),
    matched_model_name: nullableString(row.matched_model_name),
    pricing_tier_id: nullableString(meta.pricing_tier_id),
    pricing_tier_name: nullableString(meta.pricing_tier_name),
    pricing_source: pricingSource(row.pricing_source),
  };
}

function firstNonEmpty(values: Array<string | null | undefined>): string | null {
  return values.find((value): value is string => Boolean(value && value.trim().length > 0)) ?? null;
}

function sumNullableNumbers(values: Array<number | string | null | undefined>): number | null {
  let total = 0;
  let found = false;
  for (const value of values) {
    const number = nullableNumber(value);
    if (number === null) continue;
    total += number;
    found = true;
  }
  return found ? total : null;
}

function isErrorStatus(status: string | null | undefined): boolean {
  return String(status ?? '').toUpperCase() === 'ERROR';
}

function nullableInteger(value: number | string | null | undefined): number | null {
  const number = nullableNumber(value);
  return number === null ? null : Math.trunc(number);
}

function nullableBoolean(value: boolean | number | string | null | undefined): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === 'string') {
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
  }
  return null;
}

function pricingSource(value: string | null | undefined): GenAICost['pricing_source'] {
  return value === 'default' || value === 'custom' || value === 'provided' ? value : 'unmatched';
}

function encodeTraceSpanCursor(cursor: TraceSpanCursor): string {
  return `${cursor.startMs}\t${cursor.spanId}`;
}
