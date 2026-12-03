import type { TraceSpanKey } from '../trace/store.js';
import type { JsonValue } from '@provon/telemetry-schema';
import type {
  ConversationTraceSpanSummary,
  InferenceCallSnapshot,
  TraceStatus,
} from './trace-snapshot.js';

/**
 * Bounded trajectory read model.
 *
 * The Trajectory pane is served in two tiers:
 *
 *  1. The outline tier is embedded in the trace detail subject and in
 *     trajectory pages. It carries constant-size metadata and per-message /
 *     per-operation previews, so its wire size is O(step count) regardless of
 *     message size. It can never breach a response size cap.
 *  2. The content tier holds full message bodies, addressed
 *     by stable {@link TrajectoryStepContentRef}s and resolved on demand through
 *     the trajectory content endpoint.
 *
 * Nothing in this module performs I/O: every builder is a pure projection so
 * the same code runs in the server, edge worker, and browser.
 */

const MESSAGE_PREVIEW_LIMIT = 280;
const TEXT_ENCODER = new TextEncoder();

/** Coarse tool-call descriptor extracted without retaining the call body. */
export interface TrajectoryToolCallOutline {
  id: string | null;
  name: string | null;
}

/** Bounded descriptor of one GenAI message. */
export interface TrajectoryMessageOutline {
  role: string;
  /** UTF-8 JSON byte length of the original message; drives the expand UX. */
  byteSize: number;
  /** Bounded plain-text preview; null when the message carries no visible text. */
  preview: string | null;
  /** Tool calls declared by an assistant message; empty for every other role. */
  toolCalls: TrajectoryToolCallOutline[];
}

/** Metadata-only operation: tool arguments and results live in the content tier. */
export interface TrajectoryOperationOutline {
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
  /** UTF-8 JSON byte sizes of the deferred tool payloads; 0 when absent. */
  argumentsByteSize: number;
  resultByteSize: number;
}

/** Metadata of the foreground model call that anchors a trajectory step. */
export interface TrajectoryModelCallOutline {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  operation_name: string | null;
  status: TraceStatus;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  provider: string | null;
  model_id: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
}

// ---------------------------------------------------------------------------
// On-demand content contract
// ---------------------------------------------------------------------------

/**
 * Address of the deferred full messages for one trajectory step.
 *
 * `previousSpan` is the preceding foreground model call in conversation order,
 * not the OpenTelemetry parent of `currentSpan`. Consecutive model calls may
 * cross trace boundaries, so both references carry a complete trace/span key.
 * The first trajectory step has no predecessor and therefore uses `null`.
 *
 * Keeping this dependency in the bounded outline lets the content service read
 * exactly the two payloads needed to remove the already-rendered transcript
 * prefix from the current input. It avoids reloading an entire trace or adding
 * server-side cache state merely to recover conversation continuity.
 */
export interface TrajectoryStepContentRef {
  /** Foreground model call whose output and newly introduced input are requested. */
  readonly currentSpan: TraceSpanKey;
  /** Previous foreground model call used only as the input-delta baseline. */
  readonly previousSpan: TraceSpanKey | null;
}

/**
 * Maximum number of step content refs accepted by one trajectory content
 * request. The HTTP route rejects larger batches and the browser session chunks
 * its queue to this size, so the limit is defined once here.
 */
export const MAX_TRAJECTORY_CONTENT_REFS = 64;

/** Stable wire/cache key for a deferred trajectory step. */
export function trajectoryStepContentKey(ref: TrajectoryStepContentRef): string {
  return `${ref.currentSpan.traceId}:${ref.currentSpan.spanId}`;
}

export interface TrajectoryStepContent {
  /** Full input messages introduced since the previous foreground call. */
  input_messages: JsonValue[];
  /** Full output messages of the model call. */
  output_messages: JsonValue[];
}

/** Content entries keyed by {@link trajectoryStepContentKey}. */
export type TrajectoryContentMap = Record<string, TrajectoryStepContent>;

// ---------------------------------------------------------------------------
// Pure builders
// ---------------------------------------------------------------------------

/** UTF-8 JSON byte length of a JsonValue (0 for undefined inputs). */
export function jsonByteSize(value: JsonValue | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return TEXT_ENCODER.encode(JSON.stringify(value)).length;
}

export function messageOutline(message: JsonValue): TrajectoryMessageOutline {
  const text = messageText(message).trim();
  return {
    role: messageRole(message) ?? 'unknown',
    byteSize: jsonByteSize(message),
    preview: text.length > 0 ? truncatePreview(text) : null,
    toolCalls: toolCallOutlines(message),
  };
}

export function operationOutlineFromSummary(
  summary: ConversationTraceSpanSummary,
): TrajectoryOperationOutline {
  return {
    span_id: summary.span_id,
    parent_span_id: summary.parent_span_id,
    name: summary.name,
    status: summary.status,
    started_at: summary.started_at,
    finished_at: summary.finished_at,
    latency_ms: summary.latency_ms,
    span_type: summary.span_type,
    operation_name: summary.operation_name,
    agent_id: summary.agent_id,
    agent_name: summary.agent_name,
    workflow_name: summary.workflow_name,
    model_id: summary.model_id,
    provider: summary.provider,
    tool_name: summary.tool_name,
    tool_call_id: summary.tool_call_id,
    argumentsByteSize: jsonByteSize(summary.tool_call_arguments),
    resultByteSize: jsonByteSize(summary.tool_call_result),
  };
}

export function modelCallOutlineFromSnapshot(
  snapshot: InferenceCallSnapshot,
): TrajectoryModelCallOutline {
  return {
    trace_id: snapshot.trace_id,
    span_id: snapshot.span_id,
    parent_span_id: snapshot.parent_span_id,
    operation_name: snapshot.operation_name,
    status: snapshot.status,
    started_at: snapshot.started_at,
    finished_at: snapshot.finished_at,
    latency_ms: snapshot.latency_ms,
    provider: snapshot.provider,
    model_id: snapshot.model,
    input_tokens: snapshot.input_tokens,
    output_tokens: snapshot.output_tokens,
    total_tokens: snapshot.total_tokens,
    total_cost_usd: snapshot.total_cost_usd,
  };
}

function truncatePreview(text: string): string | null {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return null;
  return collapsed.length > MESSAGE_PREVIEW_LIMIT
    ? `${collapsed.slice(0, MESSAGE_PREVIEW_LIMIT)}…`
    : collapsed;
}

function toolCallOutlines(message: JsonValue): TrajectoryToolCallOutline[] {
  if (!isRecord(message)) return [];
  const parts = Array.isArray(message['parts'])
    ? message['parts']
    : Array.isArray(message['content'])
      ? message['content']
      : [];
  const calls: TrajectoryToolCallOutline[] = [];
  for (const part of parts) {
    if (!isRecord(part) || part['type'] !== 'tool_call') continue;
    calls.push({
      id: typeof part['id'] === 'string' ? (part['id'] as string) : null,
      name: toolCallName(part),
    });
  }
  return calls;
}

function toolCallName(part: Record<string, JsonValue>): string | null {
  if (typeof part['name'] === 'string') return part['name'];
  const fn = part['function'];
  if (fn !== null && fn !== undefined && isRecord(fn) && typeof fn['name'] === 'string') {
    return fn['name'];
  }
  return null;
}

function messageRole(message: JsonValue): string | null {
  if (!isRecord(message) || typeof message['role'] !== 'string') return null;
  return message['role'].toLowerCase();
}

function messageText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(messageText).filter(Boolean).join('\n');
  if (typeof value['content'] === 'string') return value['content'];
  if (Array.isArray(value['content'])) return value['content'].map(messageText).join('\n');
  if (Array.isArray(value['parts'])) return value['parts'].map(messageText).join('\n');
  return typeof value['text'] === 'string' ? value['text'] : '';
}

function isRecord(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
