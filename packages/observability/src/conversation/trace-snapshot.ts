import type { JsonValue, OTelUser } from '@provon/telemetry-schema';
import type { TraceRangeBounds } from '../trace-summary/query-service.js';

export type TraceStatus = 'ok' | 'error' | 'unknown';
export type ConversationContentFidelity = 'full' | 'summary-only';

export interface ConversationTraceSpanSummary {
  span_id: string;
  parent_span_id: string | null;
  name: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  span_type: string | null;
  operation_name: string | null;
  agent_id: string | null;
  agent_name: string | null;
  workflow_name: string | null;
  model_id: string | null;
  provider: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  tool_call_arguments: JsonValue | null;
  tool_call_result: JsonValue | null;
}

/**
 * Internal projection of one foreground model call.
 *
 * Inputs and outputs are preserved exactly as observed. Conversation turns and
 * input deltas are derived later by the trajectory service.
 */
export interface InferenceCallSnapshot {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  operation_name: string | null;
  status: TraceStatus;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  model: string | null;
  provider: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  input_messages: JsonValue[];
  output_messages: JsonValue[];
  operations: ConversationTraceSpanSummary[];
}

export interface ConversationTraceSnapshot {
  trace_id: string;
  root_span_id: string | null;
  root_span_name: string;
  status: TraceStatus;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  span_count: number;
  error_span_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  user: OTelUser | null;
  conversation_id: string | null;
  environments: string[];
  span_types: string[];
  models: string[];
  providers: string[];
  content_fidelity: ConversationContentFidelity;
  messages: JsonValue[];
  input_preview: string | null;
  output_preview: string | null;
  system_instructions: JsonValue | null;
  tool_definitions: JsonValue | null;
  semantic_spans: ConversationTraceSpanSummary[];
  error_types: string[];
}

export interface ConversationTraceCursor {
  startedAt: number;
  traceId: string;
}

export interface ListConversationTracesOptions {
  limit?: number;
  cursor?: ConversationTraceCursor;
  /**
   * When provided, returns a page centered on the trace with this id.
   * Mutually exclusive with `cursor`.
   */
  anchorTraceId?: string;
  range?: TraceRangeBounds;
  signal?: AbortSignal;
}

export interface ConversationTracePage {
  traces: ConversationTraceSnapshot[];
  pagination: ConversationTracePagination;
}

export interface ConversationTracePagination {
  limit: number;
  nextCursor: ConversationTraceCursor | null;
  /**
   * Cursor for the page in the newer direction (toward the most recent trace).
   * Null when the page already includes the newest trace or when no anchor was
   * used (non-anchor pages only paginate forward).
   */
  prevCursor: ConversationTraceCursor | null;
  /** 0-based index of the anchor trace within `traces`. */
  anchorIndex?: number | null;
  /** Total trace count for the conversation, when known. */
  totalTraceCount?: number | null;
}
