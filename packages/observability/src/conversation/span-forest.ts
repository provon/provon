/**
 * Conversation-scoped span forest (the read model behind the detail Tree pane).
 *
 * The fused detail view shows one conversation through two panes: Trajectory
 * renders its turns as messages, and Tree renders the span forest of *every*
 * trace in the conversation rather than only the anchor trace. The Tree pane
 * therefore needs one span forest across a set of traces, which is what this
 * service produces.
 *
 * It reuses the same building blocks as `listConversationTraces` — the summary
 * query service to enumerate the conversation's traces, and the payload reader
 * to hydrate their spans — so both panes agree on which traces make up the
 * conversation and in which order.
 */
import type { OTelSpan } from '@provon/telemetry-schema';
import type {
  TelemetrySummaryQueryService,
  TraceListCursor,
  TraceSummary,
} from '../trace-summary/query-service.js';
import type { TracePayloadReader } from '../trace/store.js';
import { buildTraceSpanSummaries, type TraceSpanSummary } from '../trace/overview.js';
import type { TraceRangeBounds } from '../trace-summary/query-service.js';
import { CONVERSATION_SPAN_FOREST_BUDGET } from './span-budget.js';

export interface ConversationSpanForestDependencies {
  summaryQueryService: TelemetrySummaryQueryService;
  tracePayloadReader: TracePayloadReader;
}

export interface ConversationSpanForestOptions {
  /** Maximum number of traces to hydrate. */
  traceLimit?: number;
  /** Continue with traces older than this keyset cursor. */
  cursor?: TraceListCursor;
  range?: TraceRangeBounds;
  signal?: AbortSignal;
}

/** One trace of the conversation, as a Tree-pane root group. */
export interface ConversationTraceSpanGroup {
  traceId: string;
  rootSpanId: string | null;
  rootSpanName: string;
  startedAt: number;
  /** 1-based turn number in chronological order, matching the Trajectory pane. */
  turnNumber: number;
}

export interface ConversationSpanForest {
  conversationId: string;
  /** Chronological (oldest-first) — the same order the Trajectory pane uses. */
  traceGroups: ConversationTraceSpanGroup[];
  /** Span summaries of every hydrated trace, grouped by trace in `traceGroups` order. */
  spanSummaries: TraceSpanSummary[];
  /** Number of span summaries in this window (after the span budget). */
  totalSpanCount: number;
  /** Span count recorded by the trace summaries for this trace window. */
  expectedSpanCount: number;
  /** True when the span budget cut the window short. */
  spansTruncated: boolean;
  /** True when the conversation has more traces than `traceLimit`. */
  hasMoreTraces: boolean;
}

const DEFAULT_TRACE_LIMIT = 50;
const MAX_TRACE_LIMIT = 200;

/**
 * Loads the span forest of a conversation for a window of up to `traceLimit`
 * traces, ordered oldest trace first and, within a trace, by start time. Traces
 * are enumerated newest-first (the keyset order the summary store supports) and
 * then reversed, so truncation drops the oldest turns rather than the ones the
 * user is most likely looking at. A cursor continues with traces older than the
 * previous window.
 */
export async function getConversationSpanForest(
  stores: ConversationSpanForestDependencies,
  projectId: string,
  conversationId: string,
  opts: ConversationSpanForestOptions = {},
): Promise<ConversationSpanForest> {
  const traceLimit = clampInt(opts.traceLimit, DEFAULT_TRACE_LIMIT, MAX_TRACE_LIMIT);
  const traceRows = await stores.summaryQueryService.listTraces(projectId, {
    limit: traceLimit + 1,
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
    ...(opts.range ? { range: opts.range } : {}),
    filters: [conversationIdFilter(conversationId)],
  });
  const hasMoreTraces = traceRows.length > traceLimit;
  // Newest-first from the store; reverse for the chronological Tree order.
  const pageRows = (hasMoreTraces ? traceRows.slice(0, traceLimit) : traceRows).slice().reverse();

  if (pageRows.length === 0) {
    return {
      conversationId,
      traceGroups: [],
      spanSummaries: [],
      totalSpanCount: 0,
      expectedSpanCount: 0,
      spansTruncated: false,
      hasMoreTraces,
    };
  }

  // Tree summaries need hot columns only; the outline tier avoids hydrating
  // raw span payloads for unrelated infrastructure spans.
  const hydrated = await stores.tracePayloadReader.listTraceSpansForTraceIds(
    projectId,
    pageRows.map((row) => row.trace_id),
    { signal: opts.signal, payloadTier: 'outline', budget: CONVERSATION_SPAN_FOREST_BUDGET },
  );
  const forest = buildConversationSpanForest(pageRows, hydrated.spans);

  return {
    conversationId,
    traceGroups: forest.traceGroups,
    spanSummaries: forest.spanSummaries,
    totalSpanCount: forest.totalSpanCount,
    expectedSpanCount: pageRows.reduce((total, row) => total + row.span_count, 0),
    spansTruncated: hydrated.truncated,
    hasMoreTraces,
  };
}

/**
 * Pure forest projection consumed by the whole-conversation span overview view
 * and the fused detail subject, so both build the Tree pane from identical inputs.
 * Given the chronological trace rows of a window and the
 * hydrated spans for those traces, produce one Tree root group per trace plus the
 * flattened, time-ordered span summaries of every trace in the window.
 */
export function buildConversationSpanForest(
  pageRows: readonly TraceSummary[],
  spans: readonly OTelSpan[],
): {
  traceGroups: ConversationTraceSpanGroup[];
  spanSummaries: TraceSpanSummary[];
  totalSpanCount: number;
} {
  const spansByTraceId = groupSpansByTraceId(spans);
  const traceGroups: ConversationTraceSpanGroup[] = [];
  const spanSummaries: TraceSpanSummary[] = [];

  for (const [index, row] of pageRows.entries()) {
    const traceSpans = (spansByTraceId.get(row.trace_id) ?? [])
      .slice()
      .sort((a, b) => a.start_ms - b.start_ms || a.span_id.localeCompare(b.span_id));
    spanSummaries.push(...buildTraceSpanSummaries(traceSpans));
    traceGroups.push({
      traceId: row.trace_id,
      rootSpanId: rootSpanIdOf(traceSpans, row),
      rootSpanName: row.root_span_name || traceSpans[0]?.name || row.trace_id,
      startedAt: row.started_at,
      turnNumber: index + 1,
    });
  }

  return { traceGroups, spanSummaries, totalSpanCount: spanSummaries.length };
}

/**
 * The trace's own root span: the one span with no parent inside the trace. A
 * span whose parent lives in another trace (or was dropped) is not a root of
 * this trace, so fall back to the summary row and then the earliest span.
 */
function rootSpanIdOf(traceSpans: readonly OTelSpan[], row: TraceSummary): string | null {
  const spanIds = new Set(traceSpans.map((span) => span.span_id));
  const root = traceSpans.find((span) => !span.parent_span_id || !spanIds.has(span.parent_span_id));
  return root?.span_id ?? row.root_span_id ?? traceSpans[0]?.span_id ?? null;
}

function conversationIdFilter(conversationId: string) {
  return {
    type: 'stringOptions' as const,
    column: 'conversationId',
    operator: 'any of' as const,
    value: [conversationId],
  };
}

function groupSpansByTraceId(spans: readonly OTelSpan[]): Map<string, OTelSpan[]> {
  const grouped = new Map<string, OTelSpan[]>();
  for (const span of spans) {
    const traceSpans = grouped.get(span.trace_id);
    if (traceSpans) traceSpans.push(span);
    else grouped.set(span.trace_id, [span]);
  }
  return grouped;
}

function clampInt(value: number | undefined, fallback: number, maximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(maximum, Math.floor(value!)));
}
