import type { OTelSpan } from '@provon/telemetry-schema';
import type { TelemetryAppendOptions } from '../telemetry-append.js';
import type { TraceRangeBounds } from '../trace-summary/read-model.js';
import type { TraceOverview, TraceOverviewOptions } from './overview.js';

export type {
  TraceOverview,
  TraceOverviewOptions,
  TraceOverviewSummary,
  TraceSpanSummary,
} from './overview.js';

/**
 * Persistence-ready span data.
 *
 * TraceStore implementations persist these records as provided. Ingest and
 * writer pipelines own pre-write payload shaping, including trace attachment
 * externalization or sanitization; the storage layer does not enforce that
 * invariant.
 */
export interface PreparedSpanWrite {
  sourceSpan: OTelSpan;
  enrichedSpan: OTelSpan;
}

export interface SpanListOptions {
  ingestedAfterMs?: number;
  startMs?: number;
  endMs?: number;
  cursor?: SpanListCursor;
  limit?: number;
  includePayload?: boolean;
}

export interface SpanListCursor {
  startMs: number;
  spanId: string;
}

export interface SpanListResult {
  spans: OTelSpan[];
  pagination: {
    limit: number;
    nextCursor: SpanListCursor | null;
  };
}

/**
 * Span payload hydration tier for trace-scoped multi-span reads.
 *
 * - `full` (default): complete spans, including raw attributes and GenAI
 *   message bodies. Required when the caller projects full content (the
 *   on-demand trajectory content endpoint) or needs the original OTel shape.
 * - `outline`: bounded read-model tier. Every span keeps its indexed hot
 *   columns; the raw span JSON is retained only for GenAI-semantic spans
 *   (model calls and tool/agent operations) and dropped for unrelated
 *   infrastructure spans. Callers build wire-safe outlines from this tier and
 *   must never expose message bodies from it — non-semantic spans omit them by
 *   construction.
 */
export type SpanPayloadTier = 'full' | 'outline';

export interface TraceReadOptions {
  signal?: AbortSignal;
  payloadTier?: SpanPayloadTier;
  /**
   * Optional time bound used to prune warehouse partitions. It is a
   * performance hint: callers pad it generously around the rows they know
   * they need, and stores may apply it to both `event_date` and the span
   * start time.
   */
  range?: TraceRangeBounds;
}

/**
 * Upper bound on the spans one multi-trace read may hydrate.
 *
 * A conversation window has no inherent size: a long agent session can hold
 * hundreds of traces whose GenAI spans each carry full message payloads. Read
 * models therefore have to state what they can afford before the query runs,
 * because the alternative — discovering the size after loading, parsing and
 * projecting everything — costs the memory regardless of whether the response
 * is ultimately sent.
 */
export interface SpanBudget {
  /** Hard cap on spans returned. Reads stop here and report truncation. */
  maxSpans: number;
}

export interface BudgetedTraceReadOptions extends TraceReadOptions {
  budget: SpanBudget;
  /** Trace whose spans must be ordered before surrounding context under the budget. */
  priorityTraceId?: string;
}

/** Spans plus whether the budget cut the result short. */
export interface BudgetedSpanResult {
  spans: OTelSpan[];
  /**
   * True when more spans matched than the budget allowed. Callers surface this
   * rather than silently presenting a partial window as complete.
   */
  truncated: boolean;
}

export interface TraceSpanKey {
  traceId: string;
  spanId: string;
}

export interface TracePayloadReader {
  /**
   * Hydrate spans across several traces, bounded by an explicit budget.
   *
   * The budget is required: every caller reads a conversation window whose size
   * it does not control, so there is no correct default for "as many as there
   * are".
   */
  listTraceSpansForTraceIds(
    projectId: string,
    traceIds: readonly string[],
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult>;
  /**
   * Hydrate spans emitted under one dispatched task run, ordered chronologically
   * across traces. Spans carry the run's task_run_id column at ingestion time.
   */
  listTaskRunSpans(
    projectId: string,
    taskRunId: string,
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult>;
  /** Read complete payloads for exactly the addressed spans. */
  listTraceSpansByKeys(
    projectId: string,
    keys: readonly TraceSpanKey[],
    opts?: Pick<TraceReadOptions, 'signal'>,
  ): Promise<OTelSpan[]>;
  /**
   * Read one span by its conversation id and span id. Span ids are unique
   * within a conversation, so this resolves a conversation-scoped deep link to
   * the trace that owns the span without knowing the trace id.
   */
  getConversationSpan(
    projectId: string,
    conversationId: string,
    spanId: string,
    opts?: Pick<TraceReadOptions, 'signal' | 'range'>,
  ): Promise<OTelSpan | null>;
}

export interface TraceSpanListOptions extends TraceReadOptions {
  cursor?: SpanListCursor;
  limit?: number;
}

export interface TraceStore extends TracePayloadReader {
  /**
   * Append already-prepared span records.
   *
   * Callers must run any ingest-time transformations before this point. This
   * keeps TraceStore focused on persistence and query behavior instead of
   * depending on blob/media infrastructure.
   */
  appendSpans(
    projectId: string,
    spans: PreparedSpanWrite[],
    options?: TelemetryAppendOptions,
  ): Promise<void>;
  listTraceSpans(projectId: string, traceId: string): Promise<OTelSpan[]>;
  listTraceSpansPage(
    projectId: string,
    traceId: string,
    opts?: TraceSpanListOptions,
  ): Promise<SpanListResult>;
  getTraceOverview(
    projectId: string,
    traceId: string,
    opts?: TraceOverviewOptions,
  ): Promise<TraceOverview | null>;
  /**
   * Resolve the root span id of every requested trace in one read.
   * Traces without a resolvable root are absent from the map.
   */
  getTraceRootSpanIds(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>>;
  getSpan(
    projectId: string,
    traceId: string,
    spanId: string,
    opts?: TraceReadOptions,
  ): Promise<OTelSpan | null>;
  listSpans(projectId: string, opts?: SpanListOptions): Promise<SpanListResult>;
  countSpans(projectId: string): Promise<number>;
  clear(projectId: string): Promise<void>;
}
