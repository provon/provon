import type { FilterState } from '../list-filter.js';
import type { TraceIssueFilter } from './issue-filter.js';

/**
 * Conversation I/O carried by every list summary.
 *
 * Input is the trace's last user message; Output is its last assistant message
 * that carries text. Both anchor to the newest qualifying message so they
 * describe the same turn. See `./io-preview.ts` for the selection rule.
 */
export interface TraceIoSummaryFields {
  input_preview: string | null;
  output_preview: string | null;
}

export interface TraceSummary extends TraceIoSummaryFields {
  trace_id: string;
  root_span_id: string | null;
  root_span_name: string;
  root_span_started_at: number | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  span_count: number;
  error_span_count: number;
  status: string;
  user_id: string | null;
  user_hash: string | null;
  conversation_id: string | null;
  environments: string[];
  types: string[];
  models: string[];
  providers: string[];
  agents: string[];
  workflows: string[];
  guardrail_hits: Record<string, number>;
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  first_ingested_at: number;
  last_ingested_at: number;
  updated_at: number;
}

export interface TraceStatsBucket {
  bucket_start_ms: number;
  trace_count: number;
  error_trace_count: number;
}

export interface TraceIssueCounts {
  all: number;
  errors: number;
  guardrails: number;
}

export interface TraceStats {
  start_ms: number;
  end_ms: number;
  bucket_ms: number;
  buckets: TraceStatsBucket[];
  /**
   * Counts for every preset issue view across the whole query window.
   * Unlike `buckets`, these are not scoped by the selected issue filter.
   */
  issue_counts: TraceIssueCounts;
}

export interface ConversationSummary extends TraceIoSummaryFields {
  conversation_id: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  trace_count: number;
  span_count: number;
  error_span_count: number;
  status: string;
  primary_user_id: string | null;
  user_ids: string[];
  models: string[];
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  first_ingested_at: number;
  last_ingested_at: number;
  updated_at: number;
}

export interface ObservedUserSummary {
  user_id: string;
  user_hash: string | null;
  first_seen_at: number;
  last_seen_at: number;
  trace_count: number;
  conversation_count: number;
  span_count: number;
  error_span_count: number;
  status: string;
  environments: string[];
  models: string[];
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  first_ingested_at: number;
  last_ingested_at: number;
  updated_at: number;
}

export type TraceSearchType =
  | 'trace-id'
  | 'span-id'
  | 'user-id'
  | 'conversation-id'
  | 'span-name'
  | 'operation-name'
  | 'content'
  | 'input'
  | 'output';
export type TraceLevelFilter = 'ok' | 'error' | 'unknown';

/** Absolute time bounds (epoch ms) for filtering trace summaries. */
export interface TraceRangeBounds {
  startMs: number;
  endMs: number;
}

export interface TraceListCursor {
  startedAt: number;
  traceId: string;
}

/**
 * Two-sided keyset window centered on one anchor trace.
 *
 * Detail reads need the traces immediately around a selected trace in both
 * directions. Expressing that as one window lets the store answer with a single
 * warehouse query instead of one query per direction.
 */
export interface TraceAnchorWindow {
  startedAt: number;
  traceId: string;
  /** Closest older traces to return, excluding the anchor. */
  olderLimit: number;
  /** Closest newer traces to return, excluding the anchor. */
  newerLimit: number;
}

export interface ConversationListCursor {
  startedAt: number;
  conversationId: string;
}

export interface ObservedUserListCursor {
  lastSeenAt: number;
  userId: string;
}

export interface TraceSearchOptions {
  query?: string;
  searchType?: TraceSearchType[];
}

export interface ListTraceOptions extends TraceSearchOptions {
  cursor?: TraceListCursor;
  limit?: number;
  /** Absolute time bounds (epoch ms). HTTP list APIs default to the last 24 hours when omitted. */
  range?: TraceRangeBounds;
  level?: TraceLevelFilter[];
  issue?: TraceIssueFilter;
  /** Exact trace ids to include. Used by event-driven trace consumers. */
  traceIds?: readonly string[];
  /** Structured column filters combined with AND, pushed down to the store. */
  filters?: FilterState;
  /**
   * Anchor-centered two-sided window. Mutually exclusive with `cursor`; the
   * store returns up to `olderLimit + 1` older rows, the anchor row, and up to
   * `newerLimit + 1` newer rows in one query so callers can both page and
   * detect whether more rows exist on either side.
   */
  anchorWindow?: TraceAnchorWindow;
}

export interface GetTraceStatsOptions extends TraceSearchOptions {
  issue?: TraceIssueFilter;
  range: TraceRangeBounds;
  level?: TraceLevelFilter[];
  filters?: FilterState;
  bucketMs: number;
  /** Exact trace ids to include. Matches ListTraceOptions.traceIds. */
  traceIds?: readonly string[];
}

export interface ListConversationOptions {
  cursor?: ConversationListCursor;
  limit?: number;
  /** Absolute time bounds (epoch ms) for filtering conversation started_at. */
  range?: TraceRangeBounds;
  search?: string;
  searchType?: TraceSearchType[];
  issue?: TraceIssueFilter;
  userId?: string | null;
  /** Structured column filters combined with AND, pushed down to the store. */
  filters?: FilterState;
}

export interface ListObservedUserOptions {
  cursor?: ObservedUserListCursor;
  limit?: number;
  /** Absolute time bounds (epoch ms) for filtering user last_seen_at. */
  range?: TraceRangeBounds;
  /** Exact observed user id. Used by detail lookups that are independent of list ranges. */
  userId?: string;
  search?: string;
  /** Structured column filters combined with AND, pushed down to the store. */
  filters?: FilterState;
}
