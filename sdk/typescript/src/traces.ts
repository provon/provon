import { ProvonError } from './errors.js';
import type { HttpTransport } from './http.js';
import { isRecord, normalizeJson } from './json.js';
import {
  expectArray,
  expectBoolean,
  expectEnum,
  expectFiniteNumber,
  expectNullableNumber,
  expectNullableString,
  expectRecord,
  expectString,
  expectStringArray,
  optionalBoolean,
  optionalFiniteNumber,
  parsePagination,
} from './parse.js';
import type {
  IngestBytesOptions,
  JsonObject,
  JsonValue,
  OtlpTraceExport,
  ProjectRequestOptions,
  RequestOptions,
  TraceIngestResult,
  TraceList,
  TraceListRequest,
  TraceOverview,
  TraceOverviewRequest,
  TraceOverviewSummary,
  TracePagination,
  TraceSpan,
  TraceSpanEvent,
  TraceSpanList,
  TraceSpanSummary,
  TraceSpansRequest,
  TraceSummary,
  TracesApi,
} from './types.js';

const SPAN_KINDS = ['INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'] as const;
const SPAN_STATUSES = ['UNSET', 'OK', 'ERROR'] as const;
const TRACE_SEARCH_TYPES = [
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'content',
  'input',
  'output',
] as const;
const TRACE_LEVELS = ['ok', 'error', 'unknown'] as const;

function invalidRequest(message: string): ProvonError {
  return new ProvonError(message, { code: 'invalid_request' });
}

function trailingError(path: string, message: string): ProvonError {
  return new ProvonError(`Provon returned an invalid response: ${path} ${message}.`, {
    code: 'invalid_response',
  });
}

function resolveProjectId(options: ProjectRequestOptions): string | undefined {
  if (options.projectId === undefined) return undefined;
  if (typeof options.projectId !== 'string' || options.projectId.length === 0) {
    throw invalidRequest('projectId must be a non-empty string.');
  }
  return options.projectId;
}

function tracesPath(projectId: string | undefined, suffix: string): string {
  if (projectId !== undefined) {
    return `/v1/projects/${encodeURIComponent(projectId)}/traces${suffix}`;
  }
  return `/v1/traces${suffix}`;
}

function requirePathParam(value: string, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidRequest(`${name} must be a non-empty string.`);
  }
  return value;
}

function optionalInputString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw invalidRequest(`${name} must be a string.`);
  return value;
}

function validateLimit(limit: number | undefined, name = 'limit'): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw invalidRequest(`${name} must be an integer between 1 and 500.`);
  }
  return limit;
}

function joinSearchTypes(value: TraceListRequest['searchType']): string | undefined {
  if (value === undefined) return undefined;
  const values = Array.isArray(value) ? value : [value];
  if (values.some((item) => !(TRACE_SEARCH_TYPES as readonly string[]).includes(item))) {
    throw invalidRequest(`searchType must contain: ${TRACE_SEARCH_TYPES.join(', ')}.`);
  }
  return values.length > 0 ? values.join(',') : undefined;
}

function joinLevels(value: TraceListRequest['level']): string | undefined {
  if (value === undefined) return undefined;
  const values = Array.isArray(value) ? value : [value];
  if (values.some((item) => !(TRACE_LEVELS as readonly string[]).includes(item))) {
    throw invalidRequest(`level must contain: ${TRACE_LEVELS.join(', ')}.`);
  }
  return values.length > 0 ? values.join(',') : undefined;
}

function parseTraceSummary(value: unknown, path: string): TraceSummary {
  const raw = expectRecord(value, path);
  const guardrailRaw = expectRecord(raw.guardrail_hits, `${path}.guardrail_hits`);
  const guardrailHits: Record<string, number> = {};
  for (const [key, item] of Object.entries(guardrailRaw)) {
    guardrailHits[key] = expectFiniteNumber(item, `${path}.guardrail_hits.${key}`);
  }
  return {
    trace_id: expectString(raw.trace_id, `${path}.trace_id`),
    root_span_id: expectNullableString(raw.root_span_id, `${path}.root_span_id`),
    root_span_name: expectString(raw.root_span_name, `${path}.root_span_name`),
    root_span_started_at: expectNullableNumber(
      raw.root_span_started_at,
      `${path}.root_span_started_at`,
    ),
    started_at: expectFiniteNumber(raw.started_at, `${path}.started_at`),
    finished_at: expectNullableNumber(raw.finished_at, `${path}.finished_at`),
    duration_ms: expectNullableNumber(raw.duration_ms, `${path}.duration_ms`),
    span_count: expectFiniteNumber(raw.span_count, `${path}.span_count`),
    error_span_count: expectFiniteNumber(raw.error_span_count, `${path}.error_span_count`),
    status: expectString(raw.status, `${path}.status`),
    user_id: expectNullableString(raw.user_id, `${path}.user_id`),
    user_hash: expectNullableString(raw.user_hash, `${path}.user_hash`),
    conversation_id: expectNullableString(raw.conversation_id, `${path}.conversation_id`),
    environments: expectStringArray(raw.environments, `${path}.environments`),
    types: expectStringArray(raw.types, `${path}.types`),
    models: expectStringArray(raw.models, `${path}.models`),
    providers: expectStringArray(raw.providers, `${path}.providers`),
    agents: expectStringArray(raw.agents, `${path}.agents`),
    workflows: expectStringArray(raw.workflows, `${path}.workflows`),
    guardrail_hits: guardrailHits,
    input_tokens: expectFiniteNumber(raw.input_tokens, `${path}.input_tokens`),
    output_tokens: expectFiniteNumber(raw.output_tokens, `${path}.output_tokens`),
    reasoning_output_tokens: expectFiniteNumber(
      raw.reasoning_output_tokens,
      `${path}.reasoning_output_tokens`,
    ),
    cache_creation_input_tokens: expectFiniteNumber(
      raw.cache_creation_input_tokens,
      `${path}.cache_creation_input_tokens`,
    ),
    cache_read_input_tokens: expectFiniteNumber(
      raw.cache_read_input_tokens,
      `${path}.cache_read_input_tokens`,
    ),
    total_tokens: expectFiniteNumber(raw.total_tokens, `${path}.total_tokens`),
    total_cost_usd: expectFiniteNumber(raw.total_cost_usd, `${path}.total_cost_usd`),
    first_ingested_at: expectFiniteNumber(raw.first_ingested_at, `${path}.first_ingested_at`),
    last_ingested_at: expectFiniteNumber(raw.last_ingested_at, `${path}.last_ingested_at`),
    updated_at: expectFiniteNumber(raw.updated_at, `${path}.updated_at`),
    input_preview: expectNullableString(raw.input_preview, `${path}.input_preview`),
    output_preview: expectNullableString(raw.output_preview, `${path}.output_preview`),
  };
}

function parseOverviewSummary(value: unknown, path: string): TraceOverviewSummary {
  const raw = expectRecord(value, path);
  return {
    traceId: expectString(raw.traceId, `${path}.traceId`),
    rootSpanId: expectNullableString(raw.rootSpanId, `${path}.rootSpanId`),
    rootSpanName: expectNullableString(raw.rootSpanName, `${path}.rootSpanName`),
    startMs: expectFiniteNumber(raw.startMs, `${path}.startMs`),
    endMs: expectFiniteNumber(raw.endMs, `${path}.endMs`),
    durationMs: expectFiniteNumber(raw.durationMs, `${path}.durationMs`),
    spanCount: expectFiniteNumber(raw.spanCount, `${path}.spanCount`),
    errorSpanCount: expectFiniteNumber(raw.errorSpanCount, `${path}.errorSpanCount`),
    totalCostUsd: expectNullableNumber(raw.totalCostUsd, `${path}.totalCostUsd`),
    environment: expectNullableString(raw.environment, `${path}.environment`),
    modelId: expectNullableString(raw.modelId, `${path}.modelId`),
    providerName: expectNullableString(raw.providerName, `${path}.providerName`),
    spanType: expectNullableString(raw.spanType, `${path}.spanType`),
    userId: expectNullableString(raw.userId, `${path}.userId`),
    conversationId: expectNullableString(raw.conversationId, `${path}.conversationId`),
    inputPreview: expectNullableString(raw.inputPreview, `${path}.inputPreview`),
    outputPreview: expectNullableString(raw.outputPreview, `${path}.outputPreview`),
  };
}

function parseSpanSummary(value: unknown, path: string): TraceSpanSummary {
  const raw = expectRecord(value, path);
  return {
    traceId: expectString(raw.traceId, `${path}.traceId`),
    spanId: expectString(raw.spanId, `${path}.spanId`),
    parentSpanId: expectNullableString(raw.parentSpanId, `${path}.parentSpanId`),
    name: expectString(raw.name, `${path}.name`),
    kind: expectEnum(raw.kind, SPAN_KINDS, `${path}.kind`),
    startMs: expectFiniteNumber(raw.startMs, `${path}.startMs`),
    endMs: expectFiniteNumber(raw.endMs, `${path}.endMs`),
    status: expectEnum(raw.status, SPAN_STATUSES, `${path}.status`),
    inputCostUsd: expectNullableNumber(raw.inputCostUsd, `${path}.inputCostUsd`),
    outputCostUsd: expectNullableNumber(raw.outputCostUsd, `${path}.outputCostUsd`),
    reasoningOutputCostUsd: expectNullableNumber(
      raw.reasoningOutputCostUsd,
      `${path}.reasoningOutputCostUsd`,
    ),
    cacheCreationInputCostUsd: expectNullableNumber(
      raw.cacheCreationInputCostUsd,
      `${path}.cacheCreationInputCostUsd`,
    ),
    cacheReadInputCostUsd: expectNullableNumber(
      raw.cacheReadInputCostUsd,
      `${path}.cacheReadInputCostUsd`,
    ),
    totalCostUsd: expectNullableNumber(raw.totalCostUsd, `${path}.totalCostUsd`),
    inputTokens: expectNullableNumber(raw.inputTokens, `${path}.inputTokens`),
    outputTokens: expectNullableNumber(raw.outputTokens, `${path}.outputTokens`),
    reasoningOutputTokens: expectNullableNumber(
      raw.reasoningOutputTokens,
      `${path}.reasoningOutputTokens`,
    ),
    cacheCreationInputTokens: expectNullableNumber(
      raw.cacheCreationInputTokens,
      `${path}.cacheCreationInputTokens`,
    ),
    cacheReadInputTokens: expectNullableNumber(
      raw.cacheReadInputTokens,
      `${path}.cacheReadInputTokens`,
    ),
    environment: expectNullableString(raw.environment, `${path}.environment`),
    modelId: expectNullableString(raw.modelId, `${path}.modelId`),
    providerName: expectNullableString(raw.providerName, `${path}.providerName`),
    spanType: expectNullableString(raw.spanType, `${path}.spanType`),
    userId: expectNullableString(raw.userId, `${path}.userId`),
    conversationId: expectNullableString(raw.conversationId, `${path}.conversationId`),
  };
}

function parseOverview(value: unknown): TraceOverview {
  const raw = expectRecord(value, 'response');
  if (raw.summary === undefined) {
    throw trailingError('response.summary', 'must be present');
  }
  const spanSummariesRaw = expectArray(raw.spanSummaries, 'response.spanSummaries');
  const overview: TraceOverview = {
    summary: parseOverviewSummary(raw.summary, 'response.summary'),
    spanSummaries: spanSummariesRaw.map((item, index) =>
      parseSpanSummary(item, `response.spanSummaries[${index}]`),
    ),
  };
  if (raw.spanLimit !== undefined) {
    overview.spanLimit =
      raw.spanLimit === null ? null : expectFiniteNumber(raw.spanLimit, 'response.spanLimit');
  }
  if (raw.nextSpanCursor !== undefined) {
    overview.nextSpanCursor =
      raw.nextSpanCursor === null
        ? null
        : expectString(raw.nextSpanCursor, 'response.nextSpanCursor');
  }
  const hasMoreSpans = optionalBoolean(raw, 'hasMoreSpans', 'response');
  if (hasMoreSpans !== undefined) overview.hasMoreSpans = hasMoreSpans;
  const totalSpanCount = optionalFiniteNumber(raw, 'totalSpanCount', 'response');
  if (totalSpanCount !== undefined) overview.totalSpanCount = totalSpanCount;
  return overview;
}

function expectJsonRecord(value: unknown, path: string): Record<string, JsonValue> {
  const raw = expectRecord(value, path);
  return raw as Record<string, JsonValue>;
}

function parseSpanEvent(value: unknown, path: string): TraceSpanEvent {
  const raw = expectRecord(value, path);
  return {
    name: expectString(raw.name, `${path}.name`),
    time_ms: expectFiniteNumber(raw.time_ms, `${path}.time_ms`),
    attributes: expectJsonRecord(raw.attributes, `${path}.attributes`),
  };
}

function parseTraceSpan(value: unknown, path: string): TraceSpan {
  const raw = expectRecord(value, path);
  const eventsRaw = expectArray(raw.events, `${path}.events`);
  const span: TraceSpan = {
    user_id: expectNullableString(raw.user_id, `${path}.user_id`),
    conversation_id: expectNullableString(raw.conversation_id, `${path}.conversation_id`),
    trace_id: expectString(raw.trace_id, `${path}.trace_id`),
    span_id: expectString(raw.span_id, `${path}.span_id`),
    parent_span_id: expectNullableString(raw.parent_span_id, `${path}.parent_span_id`),
    name: expectString(raw.name, `${path}.name`),
    kind: expectEnum(raw.kind, SPAN_KINDS, `${path}.kind`),
    start_ms: expectFiniteNumber(raw.start_ms, `${path}.start_ms`),
    end_ms: expectFiniteNumber(raw.end_ms, `${path}.end_ms`),
    status: expectEnum(raw.status, SPAN_STATUSES, `${path}.status`),
    attributes: expectJsonRecord(raw.attributes, `${path}.attributes`),
    resource_attributes: expectJsonRecord(raw.resource_attributes, `${path}.resource_attributes`),
    scope_name: expectNullableString(raw.scope_name, `${path}.scope_name`),
    events: eventsRaw.map((item, index) => parseSpanEvent(item, `${path}.events[${index}]`)),
  };
  if (raw.user !== undefined) {
    span.user = raw.user === null ? null : (raw.user as JsonValue);
  }
  if (raw.gen_ai !== undefined) {
    span.gen_ai = raw.gen_ai === null ? null : (raw.gen_ai as JsonValue);
  }
  return span;
}

function parseTraceIngestResult(value: unknown): TraceIngestResult {
  const raw = expectRecord(value, 'response');
  const partial = expectJsonRecord(raw.partialSuccess, 'response.partialSuccess');
  return {
    partialSuccess: partial as JsonObject,
    queued: expectBoolean(raw.queued, 'response.queued'),
    jobId: expectString(raw.jobId, 'response.jobId'),
  };
}

export class TracesApiImpl implements TracesApi {
  constructor(private readonly http: HttpTransport) {}

  async ingest(request: OtlpTraceExport, options: RequestOptions = {}): Promise<TraceIngestResult> {
    const raw = normalizeJson(request, 'OTLP trace export');
    if (!isRecord(raw) || !Array.isArray(raw.resourceSpans)) {
      throw invalidRequest('resourceSpans must be an array.');
    }
    const response = await this.http.requestJson({
      method: 'POST',
      path: '/v1/traces',
      json: raw,
      options,
    });
    return parseTraceIngestResult(response);
  }

  async ingestBytes(body: Uint8Array, options: IngestBytesOptions): Promise<TraceIngestResult> {
    if (!(body instanceof Uint8Array)) {
      throw invalidRequest('body must be a Uint8Array.');
    }
    if (
      options.contentType !== 'application/json' &&
      options.contentType !== 'application/x-protobuf'
    ) {
      throw invalidRequest("contentType must be 'application/json' or 'application/x-protobuf'.");
    }
    if (
      options.contentEncoding !== undefined &&
      options.contentEncoding !== 'identity' &&
      options.contentEncoding !== 'gzip' &&
      options.contentEncoding !== 'deflate'
    ) {
      throw invalidRequest("contentEncoding must be 'identity', 'gzip' or 'deflate'.");
    }
    const response = await this.http.requestJson({
      method: 'POST',
      path: '/v1/traces',
      bytes: body,
      contentType: options.contentType,
      contentEncoding: options.contentEncoding,
      options,
    });
    return parseTraceIngestResult(response);
  }

  async list(
    request: TraceListRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<TraceList> {
    const issue = request.issue;
    if (issue !== undefined && issue !== 'errors' && issue !== 'guardrails') {
      throw invalidRequest("issue must be 'errors' or 'guardrails'.");
    }
    const queryParam = optionalInputString(request.query, 'query');
    const cursor = optionalInputString(request.cursor, 'cursor');
    const filter = optionalInputString(request.filter, 'filter');
    const range = optionalInputString(request.range, 'range');
    const response = await this.http.requestJson({
      method: 'GET',
      path: tracesPath(resolveProjectId(options), ''),
      query: {
        limit: validateLimit(request.limit),
        cursor,
        query: queryParam,
        searchType: joinSearchTypes(request.searchType),
        level: joinLevels(request.level),
        issue,
        filter,
        range,
      },
      options,
    });
    const raw = expectRecord(response, 'response');
    const traceItems = expectArray(raw.traces, 'response.traces');
    const pagination: TracePagination = parsePagination(raw.pagination, 'response.pagination');
    return {
      traces: traceItems.map((item, index) => parseTraceSummary(item, `response.traces[${index}]`)),
      pagination,
    };
  }

  async get(
    traceId: string,
    request: TraceOverviewRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<TraceOverview> {
    const id = requirePathParam(traceId, 'traceId');
    const cursor = optionalInputString(request.cursor, 'cursor');
    const response = await this.http.requestJson({
      method: 'GET',
      path: tracesPath(resolveProjectId(options), `/${encodeURIComponent(id)}`),
      query: { limit: validateLimit(request.limit), cursor },
      options,
    });
    return parseOverview(response);
  }

  async spans(
    traceId: string,
    request: TraceSpansRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<TraceSpanList> {
    const id = requirePathParam(traceId, 'traceId');
    const cursor = optionalInputString(request.cursor, 'cursor');
    const response = await this.http.requestJson({
      method: 'GET',
      path: tracesPath(resolveProjectId(options), `/${encodeURIComponent(id)}/spans`),
      query: { limit: validateLimit(request.limit), cursor },
      options,
    });
    const raw = expectRecord(response, 'response');
    const spanItems = expectArray(raw.spans, 'response.spans');
    return {
      spans: spanItems.map((item, index) => parseTraceSpan(item, `response.spans[${index}]`)),
      pagination: parsePagination(raw.pagination, 'response.pagination'),
    };
  }
}
