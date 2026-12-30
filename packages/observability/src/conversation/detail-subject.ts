/**
 * Fused trace/conversation detail subject (the single read model behind the
 * Workbench trace detail view).
 *
 * A detail view is always about ONE ordered span evidence stream — a
 * conversation. A trace is a physical shard of that stream; when instrumentation
 * does not emit a `conversation_id`, the stream is simply sharded once and its
 * id is the anchor trace id (the same fallback `conversationIdForSpan` applies
 * during trajectory projection). The view therefore never has to branch on
 * "single trace vs conversation": it always receives one subject whose two
 * projections — the span Tree forest and the Trajectory turns — are derived from
 * the exact same hydrated span window.
 *
 * The subject is resolved once, at the boundary, so the client never loads a
 * single-trace overview and then swaps it for a whole-conversation forest after
 * mount.
 */
import type { OTelSpan } from '@provon/telemetry-schema';
import type { TelemetrySummaryQueryService, TraceSummary } from '../trace-summary/query-service.js';
import type { TracePayloadReader } from '../trace/store.js';
import type { TraceOverviewSummary, TraceSpanSummary } from '../trace/overview.js';
import type {
  ConversationTrajectoryPagination,
  ConversationTrajectoryTurn,
} from './trajectory-read-model.js';
import type { ConversationTraceSpanGroup } from './span-forest.js';
import { TRACE_DETAIL_SPAN_BUDGET } from './span-budget.js';
import {
  AnchorTraceNotFoundError,
  collectTrajectoryTraceScope,
  projectTrajectoryPage,
  readTrajectoryWindowPage,
} from './trace-service.js';
import { taskIdsFromSpans } from '../trace/task-telemetry.js';

export interface DetailSubjectDependencies {
  summaryQueryService: TelemetrySummaryQueryService;
  tracePayloadReader: TracePayloadReader;
}

export interface TraceDetailSubjectOptions {
  /** Span the deep link points at; resolved to its owning model call. */
  anchorSpanId?: string;
  /** Turn page size for the initial trajectory window. */
  trajectoryLimit?: number;
  /**
   * Anchor start time supplied by list/drawer callers. It bounds the anchor
   * lookup to one day so the warehouse can prune partitions; a wrong hint
   * falls back to an unbounded lookup rather than failing the request.
   */
  anchorStartedAt?: number;
  /**
   * Conversation id supplied by a list/drawer row. Together with
   * `anchorStartedAt` it lets the window query resolve the anchor and its
   * conversation scope in one warehouse round trip instead of a separate
   * anchor lookup.
   */
  anchorConversationId?: string;
  signal?: AbortSignal;
}

export interface ConversationDetailSubjectOptions {
  /** Selected span inside the conversation; anchors the window to its trace. */
  anchorSpanId?: string;
  /**
   * Trace anchor hint for deep links that know the owning trace (for example
   * an event or step anchor). Validated against the conversation before use.
   */
  anchorTraceId?: string;
  /** Turn page size for the initial trajectory window. */
  trajectoryLimit?: number;
  signal?: AbortSignal;
}

export interface TraceDetailSubject {
  /**
   * Normalized logical stream id: the anchor trace's explicit `conversation_id`
   * when present, otherwise the anchor trace id itself. Always non-null.
   */
  conversationId: string;
  /** Whether the stream is backed by an explicit conversation grouping. */
  hasExplicitConversation: boolean;
  anchor: { traceId: string; spanId: string | null };
  /** UI-safe summary of the anchor trace (header and metadata). */
  trace: TraceOverviewSummary;
  /** One Tree root group per trace (shard), chronological. */
  traceGroups: ConversationTraceSpanGroup[];
  /** Lightweight span summaries for the Tree pane, one forest over the window. */
  spanSummaries: TraceSpanSummary[];
  totalSpanCount: number;
  /** Trajectory turns projected from the same spans, anchor-centered. */
  turns: ConversationTrajectoryTurn[];
  trajectoryPagination: ConversationTrajectoryPagination;
  /**
   * Full span payloads for the spans currently on screen, bounded by a small
   * byte budget. The detail pane reuses these directly and only calls the
   * single-span endpoint when a selected span is absent (for example an
   * infrastructure span whose raw payload the outline tier omitted).
   */
  spanDetails: OTelSpan[];
  /** True when traces exist beyond the loaded window in either direction. */
  hasMoreTraces: boolean;
  /**
   * True when the window held more spans than the read budget allowed, so the
   * Tree and Trajectory below describe only part of it.
   */
  spansTruncated: boolean;
  /** Provon task ids attributed to spans in the hydrated window (empty for untagged telemetry). */
  taskIds: string[];
}

/** Thrown when the anchor trace cannot be located. The API maps this to 404. */
export class TraceSubjectAnchorNotFoundError extends Error {
  readonly anchorTraceId: string;
  constructor(anchorTraceId: string) {
    super(`anchor trace ${anchorTraceId} not found`);
    this.name = 'TraceSubjectAnchorNotFoundError';
    this.anchorTraceId = anchorTraceId;
  }
}

/** Thrown when a conversation has no traces. The API maps this to 404. */
export class ConversationDetailNotFoundError extends Error {
  readonly conversationId: string;
  constructor(conversationId: string) {
    super(`conversation ${conversationId} not found`);
    this.name = 'ConversationDetailNotFoundError';
    this.conversationId = conversationId;
  }
}

const DEFAULT_TRAJECTORY_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Upper bound on full span payloads returned for the detail pane. */
const MAX_REUSABLE_SPAN_DETAILS = 64;
const MAX_REUSABLE_SPAN_DETAIL_BYTES = 128 * 1024;

/**
 * Resolve the detail subject for an anchor trace in a single pass: locate the
 * anchor, normalize the stream id, bound the trace window around the anchor,
 * hydrate the traces the visible page needs, and derive both the Tree forest
 * and the anchor-centered Trajectory page from it.
 */
export async function getTraceDetailSubject(
  stores: DetailSubjectDependencies,
  projectId: string,
  anchorTraceId: string,
  opts: TraceDetailSubjectOptions = {},
): Promise<TraceDetailSubject> {
  const trajectoryLimit = clampInt(opts.trajectoryLimit, DEFAULT_TRAJECTORY_LIMIT);
  const resolution = await resolveDetailWindow(
    stores,
    projectId,
    anchorTraceId,
    trajectoryLimit,
    opts,
  );
  return loadDetailSubject(stores, projectId, resolution, {
    anchorSpanId: opts.anchorSpanId,
    trajectoryLimit,
    signal: opts.signal,
  });
}

/**
 * Resolve the detail subject from the conversation identity itself (the
 * standalone Session page URL). The anchor trace is the trace that owns the
 * selected span when one is given, otherwise the supplied trace hint, otherwise
 * the conversation's newest trace. A trace id without an explicit conversation
 * id is accepted as its own single-trace stream.
 */
export async function getConversationDetailSubject(
  stores: DetailSubjectDependencies,
  projectId: string,
  conversationId: string,
  opts: ConversationDetailSubjectOptions = {},
): Promise<TraceDetailSubject> {
  const trajectoryLimit = clampInt(opts.trajectoryLimit, DEFAULT_TRAJECTORY_LIMIT);
  const resolution = await resolveConversationDetailWindow(
    stores,
    projectId,
    conversationId,
    trajectoryLimit,
    opts,
  );
  return loadDetailSubject(stores, projectId, resolution, {
    anchorSpanId: opts.anchorSpanId?.trim() || undefined,
    trajectoryLimit,
    signal: opts.signal,
  });
}

async function loadDetailSubject(
  stores: DetailSubjectDependencies,
  projectId: string,
  resolution: DetailAnchorResolution,
  opts: { anchorSpanId?: string; trajectoryLimit: number; signal?: AbortSignal },
): Promise<TraceDetailSubject> {
  const anchorTraceId = resolution.anchorRow.trace_id;
  // Hydrate only the traces the anchor-centered page is likely to show, then
  // derive the Tree and Trajectory from that same window.
  const window = await readTrajectoryWindowPage(stores, projectId, resolution.traceRows, {
    limit: opts.trajectoryLimit,
    anchorTraceId,
    anchorSpanId: opts.anchorSpanId,
    hasMoreOlder: resolution.hasMoreOlder,
    hasMoreNewer: resolution.hasMoreNewer,
    budget: TRACE_DETAIL_SPAN_BUDGET,
    signal: opts.signal,
  });
  const trajectory = window.page;

  return {
    conversationId: resolution.conversationId,
    hasExplicitConversation: resolution.hasExplicitConversation,
    anchor: { traceId: anchorTraceId, spanId: opts.anchorSpanId ?? null },
    trace: traceOverviewSummaryFromRow(resolution.anchorRow),
    traceGroups: trajectory.traceGroups,
    spanSummaries: trajectory.spanSummaries,
    totalSpanCount: trajectory.totalSpanCount,
    turns: trajectory.turns,
    trajectoryPagination: trajectory.pagination,
    spanDetails: reusableSpanDetails(window.spans, trajectory.spanSummaries, anchorTraceId),
    hasMoreTraces: window.hasMoreOlder || window.hasMoreNewer,
    spansTruncated: trajectory.spansTruncated,
    taskIds: taskIdsFromSpans(window.spans),
  };
}

/**
 * Resolve one task run's detail subject from exactly the spans stamped with its
 * `task_run_id`.
 *
 * Runs may span several telemetry traces (one per turn) or share one session
 * trace with earlier and later runs. Scoping the hydrated span set by
 * `task_run_id` before projecting turns and the span forest yields the run's own
 * Trajectory and Tree in both cases, without mixing in other runs of the same
 * conversation. The shared session root span is not attributed to a single run,
 * so it is added back from each trace summary as the forest root. Returns null
 * when no spans for the run have been ingested yet.
 */
export async function getTaskRunDetailSubject(
  stores: DetailSubjectDependencies,
  projectId: string,
  taskRunId: string,
  opts: { trajectoryLimit?: number; signal?: AbortSignal } = {},
): Promise<TraceDetailSubject | null> {
  const trajectoryLimit = Math.min(
    200,
    clampInt(opts.trajectoryLimit, DEFAULT_TASK_RUN_TRAJECTORY_LIMIT),
  );
  const { spans, truncated } = await stores.tracePayloadReader.listTaskRunSpans(
    projectId,
    taskRunId,
    {
      signal: opts.signal,
      payloadTier: 'outline',
      budget: TRACE_DETAIL_SPAN_BUDGET,
    },
  );
  if (spans.length === 0) return null;

  const traceIds = [...new Set(spans.map((span) => span.trace_id))];
  const summaryRows = await stores.summaryQueryService.listTraces(projectId, {
    limit: traceIds.length,
    traceIds,
  });
  const summaryByTraceId = new Map(summaryRows.map((row) => [row.trace_id, row]));
  const spansByTraceId = new Map<string, OTelSpan[]>();
  for (const span of spans) {
    const list = spansByTraceId.get(span.trace_id);
    if (list) list.push(span);
    else spansByTraceId.set(span.trace_id, [span]);
  }
  const rows = traceIds
    .map((traceId) =>
      summaryRowForTaskRunSpans(spansByTraceId.get(traceId)!, summaryByTraceId.get(traceId)),
    )
    .sort(
      (left, right) =>
        left.started_at - right.started_at || left.trace_id.localeCompare(right.trace_id),
    );

  // The session root span is shared across resumed runs and therefore carries
  // no task_run_id; hydrate it by the trace summary's root id so each run's
  // forest still hangs under the conversation root.
  const presentSpanIds = new Set(spans.map((span) => `${span.trace_id}:${span.span_id}`));
  const rootKeys = rows
    .map((row) => ({ traceId: row.trace_id, spanId: row.root_span_id }))
    .filter(
      (key): key is { traceId: string; spanId: string } =>
        Boolean(key.spanId) && !presentSpanIds.has(`${key.traceId}:${key.spanId}`),
    );
  const rootSpans =
    rootKeys.length > 0
      ? await stores.tracePayloadReader.listTraceSpansByKeys(projectId, rootKeys, {
          ...(opts.signal ? { signal: opts.signal } : {}),
        })
      : [];
  for (const span of rootSpans) {
    const list = spansByTraceId.get(span.trace_id);
    if (list) list.push(span);
    else spansByTraceId.set(span.trace_id, [span]);
  }
  const hydratedSpans = [...spans, ...rootSpans];

  const anchorTraceId = rows.at(-1)!.trace_id;
  const trajectory = projectTrajectoryPage(rows, spansByTraceId, {
    limit: trajectoryLimit,
    anchorTraceId,
    hasMoreOlder: false,
    hasMoreNewer: false,
    spansTruncated: truncated,
  });
  const anchorRow = summaryByTraceId.get(anchorTraceId) ?? rows.at(-1)!;
  const explicitConversationId =
    rows.find((row) => row.conversation_id)?.conversation_id ??
    spans.find((span) => span.conversation_id)?.conversation_id ??
    null;
  const conversationId = explicitConversationId ?? anchorTraceId;
  const explicitConversation = Boolean(explicitConversationId);

  return {
    conversationId,
    hasExplicitConversation: explicitConversation,
    anchor: { traceId: anchorTraceId, spanId: null },
    trace: traceOverviewSummaryFromRow(anchorRow),
    traceGroups: trajectory.traceGroups,
    spanSummaries: trajectory.spanSummaries,
    totalSpanCount: trajectory.totalSpanCount,
    turns: trajectory.turns,
    // One run is a single bounded detail window; never page into sibling runs of its conversation.
    trajectoryPagination: {
      limit: trajectoryLimit,
      prevCursor: null,
      nextCursor: null,
    },
    spanDetails: reusableSpanDetails(hydratedSpans, trajectory.spanSummaries, anchorTraceId),
    hasMoreTraces: false,
    spansTruncated: trajectory.spansTruncated,
    taskIds: taskIdsFromSpans(spans),
  };
}

const DEFAULT_TASK_RUN_TRAJECTORY_LIMIT = 100;

/** Prefer the materialized trace summary; synthesize from run spans while summary materialization lags. */
function summaryRowForTaskRunSpans(
  traceSpans: readonly OTelSpan[],
  row: TraceSummary | undefined,
): TraceSummary {
  if (row) return row;
  const startedAt = Math.min(...traceSpans.map((span) => span.start_ms));
  const finishedAt = Math.max(...traceSpans.map((span) => span.end_ms));
  const root = traceSpans.find((span) => !span.parent_span_id) ?? traceSpans[0]!;
  const inputTokens = traceSpans.reduce(
    (sum, span) => sum + (span.gen_ai?.usage.input_tokens ?? 0),
    0,
  );
  const outputTokens = traceSpans.reduce(
    (sum, span) => sum + (span.gen_ai?.usage.output_tokens ?? 0),
    0,
  );
  const totalCostUsd = traceSpans.reduce(
    (sum, span) => sum + (span.gen_ai?.cost.total_cost_usd ?? 0),
    0,
  );
  const models = [
    ...new Set(
      traceSpans
        .map((span) => span.gen_ai?.response.model ?? span.gen_ai?.request.model)
        .filter((model): model is string => typeof model === 'string' && model.length > 0),
    ),
  ];
  return {
    trace_id: root.trace_id,
    root_span_id: root.span_id,
    root_span_name: root.name,
    root_span_started_at: root.start_ms,
    started_at: startedAt,
    finished_at: finishedAt,
    duration_ms: Math.max(0, finishedAt - startedAt),
    span_count: traceSpans.length,
    error_span_count: traceSpans.filter((span) => span.status === 'ERROR').length,
    status: traceSpans.some((span) => span.status === 'ERROR') ? 'ERROR' : 'OK',
    user_id: traceSpans.find((span) => span.user_id)?.user_id ?? null,
    user_hash: traceSpans.find((span) => span.user?.hash)?.user?.hash ?? null,
    conversation_id: traceSpans.find((span) => span.conversation_id)?.conversation_id ?? null,
    environments: [],
    types: [],
    models,
    providers: [],
    agents: [],
    workflows: [],
    guardrail_hits: {},
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: inputTokens + outputTokens,
    total_cost_usd: totalCostUsd,
    input_preview: null,
    output_preview: null,
    first_ingested_at: startedAt,
    last_ingested_at: finishedAt,
    updated_at: finishedAt,
  };
}

interface DetailAnchorResolution {
  anchorRow: TraceSummary;
  conversationId: string;
  hasExplicitConversation: boolean;
  traceRows: TraceSummary[];
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
}

async function resolveDetailWindow(
  stores: DetailSubjectDependencies,
  projectId: string,
  anchorTraceId: string,
  trajectoryLimit: number,
  opts: TraceDetailSubjectOptions,
): Promise<DetailAnchorResolution> {
  const hintedConversationId = opts.anchorConversationId?.trim();
  const hintedStartedAt =
    opts.anchorStartedAt !== undefined && Number.isFinite(opts.anchorStartedAt)
      ? opts.anchorStartedAt
      : undefined;

  // The fast path: a list/drawer row already knows the conversation and start
  // time, so one window query both resolves the anchor and scopes the page.
  if (hintedConversationId && hintedStartedAt !== undefined) {
    try {
      const scope = await collectTrajectoryTraceScope(stores, projectId, hintedConversationId, {
        anchorTraceId,
        anchorHint: { startedAt: hintedStartedAt, traceId: anchorTraceId },
        traceLimit: trajectoryLimit + 1,
      });
      if (scope.anchorRow) {
        return {
          anchorRow: scope.anchorRow,
          conversationId: hintedConversationId,
          hasExplicitConversation: true,
          traceRows: scope.rows,
          hasMoreOlder: scope.hasMoreOlder,
          hasMoreNewer: scope.hasMoreNewer,
        };
      }
    } catch (error) {
      if (!(error instanceof AnchorTraceNotFoundError)) throw error;
      // A stale list row is possible; fall through to the authoritative lookup.
    }
  }

  const anchorRow = await locateAnchor(stores, projectId, anchorTraceId, opts.anchorStartedAt);
  const explicitConversationId = anchorRow.conversation_id;
  const hasExplicitConversation = Boolean(explicitConversationId);
  const conversationId = explicitConversationId ?? anchorTraceId;
  if (!hasExplicitConversation) {
    return {
      anchorRow,
      conversationId,
      hasExplicitConversation,
      traceRows: [anchorRow],
      hasMoreOlder: false,
      hasMoreNewer: false,
    };
  }

  const scope = await collectTrajectoryTraceScope(stores, projectId, conversationId, {
    anchorTraceId,
    anchorRow,
    traceLimit: trajectoryLimit + 1,
  });
  return {
    anchorRow: scope.anchorRow ?? anchorRow,
    conversationId,
    hasExplicitConversation,
    traceRows: scope.rows,
    hasMoreOlder: scope.hasMoreOlder,
    hasMoreNewer: scope.hasMoreNewer,
  };
}

async function resolveConversationDetailWindow(
  stores: DetailSubjectDependencies,
  projectId: string,
  conversationId: string,
  trajectoryLimit: number,
  opts: ConversationDetailSubjectOptions,
): Promise<DetailAnchorResolution> {
  const conversationFilter = conversationIdFilter(conversationId);

  // A selected span identifies its owning trace, so a deep link can anchor the
  // conversation window at the trace that actually contains the span.
  const anchorSpanId = opts.anchorSpanId?.trim();
  if (anchorSpanId) {
    const span = await stores.tracePayloadReader.getConversationSpan(
      projectId,
      conversationId,
      anchorSpanId,
      { signal: opts.signal },
    );
    if (span) {
      const anchorRow = await locateConversationRow(
        stores,
        projectId,
        conversationFilter,
        span.trace_id,
      );
      if (anchorRow) {
        return scopeConversationAroundAnchor(
          stores,
          projectId,
          conversationId,
          anchorRow,
          trajectoryLimit,
        );
      }
    }
  }

  const hintTraceId = opts.anchorTraceId?.trim();
  if (hintTraceId) {
    const anchorRow = await locateConversationRow(
      stores,
      projectId,
      conversationFilter,
      hintTraceId,
    );
    if (anchorRow) {
      return scopeConversationAroundAnchor(
        stores,
        projectId,
        conversationId,
        anchorRow,
        trajectoryLimit,
      );
    }
  }

  const [newestRow] = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    filters: [conversationFilter],
  });
  if (newestRow) {
    return scopeConversationAroundAnchor(
      stores,
      projectId,
      conversationId,
      newestRow,
      trajectoryLimit,
    );
  }

  // A trace without an explicit conversation id is its own single-trace
  // stream (the same fallback `conversationIdForSpan` applies during trajectory
  // projection). Accept its trace id as the session id; a trace id that belongs
  // to an explicit conversation resolves to that conversation instead.
  const fallbackRow = await locateTraceRow(stores, projectId, conversationId);
  if (fallbackRow) {
    const explicitConversationId = fallbackRow.conversation_id?.trim();
    if (explicitConversationId) {
      return scopeConversationAroundAnchor(
        stores,
        projectId,
        explicitConversationId,
        fallbackRow,
        trajectoryLimit,
      );
    }
    return {
      anchorRow: fallbackRow,
      conversationId,
      hasExplicitConversation: false,
      traceRows: [fallbackRow],
      hasMoreOlder: false,
      hasMoreNewer: false,
    };
  }

  throw new ConversationDetailNotFoundError(conversationId);
}

async function scopeConversationAroundAnchor(
  stores: DetailSubjectDependencies,
  projectId: string,
  conversationId: string,
  anchorRow: TraceSummary,
  trajectoryLimit: number,
): Promise<DetailAnchorResolution> {
  const scope = await collectTrajectoryTraceScope(stores, projectId, conversationId, {
    anchorTraceId: anchorRow.trace_id,
    anchorRow,
    traceLimit: trajectoryLimit + 1,
  });
  return {
    anchorRow: scope.anchorRow ?? anchorRow,
    conversationId,
    hasExplicitConversation: true,
    traceRows: scope.rows,
    hasMoreOlder: scope.hasMoreOlder,
    hasMoreNewer: scope.hasMoreNewer,
  };
}

async function locateConversationRow(
  stores: DetailSubjectDependencies,
  projectId: string,
  conversationFilter: ReturnType<typeof conversationIdFilter>,
  traceId: string,
): Promise<TraceSummary | undefined> {
  const [row] = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    traceIds: [traceId],
    filters: [conversationFilter],
  });
  return row;
}

async function locateTraceRow(
  stores: DetailSubjectDependencies,
  projectId: string,
  traceId: string,
): Promise<TraceSummary | undefined> {
  const [row] = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    traceIds: [traceId],
  });
  return row;
}

function conversationIdFilter(conversationId: string) {
  return {
    type: 'stringOptions' as const,
    column: 'conversationId',
    operator: 'any of' as const,
    value: [conversationId],
  };
}

async function locateAnchor(
  stores: DetailSubjectDependencies,
  projectId: string,
  anchorTraceId: string,
  anchorStartedAt: number | undefined,
): Promise<TraceSummary> {
  const hintedRange =
    anchorStartedAt !== undefined && Number.isFinite(anchorStartedAt)
      ? { startMs: anchorStartedAt - DAY_MS, endMs: anchorStartedAt + DAY_MS }
      : undefined;
  if (hintedRange) {
    const [hinted] = await stores.summaryQueryService.listTraces(projectId, {
      limit: 1,
      traceIds: [anchorTraceId],
      range: hintedRange,
    });
    if (hinted) return hinted;
  }
  const [anchorRow] = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    traceIds: [anchorTraceId],
  });
  if (!anchorRow) throw new TraceSubjectAnchorNotFoundError(anchorTraceId);
  return anchorRow;
}

/**
 * Full payloads for the spans already on screen, in priority order (anchor
 * trace first). Infrastructure spans whose raw payload the outline tier
 * omitted stay out, so the client falls back to `getSpan` for them.
 */
function reusableSpanDetails(
  spans: readonly OTelSpan[],
  pageSummaries: readonly TraceSpanSummary[],
  anchorTraceId: string,
): OTelSpan[] {
  const byKey = new Map(spans.map((span) => [`${span.trace_id}:${span.span_id}`, span]));
  const ordered = [...pageSummaries].sort(
    (left, right) =>
      Number(right.traceId === anchorTraceId) - Number(left.traceId === anchorTraceId) ||
      left.startMs - right.startMs ||
      left.spanId.localeCompare(right.spanId),
  );
  const selected: OTelSpan[] = [];
  let bytes = 0;
  for (const summary of ordered) {
    if (selected.length >= MAX_REUSABLE_SPAN_DETAILS) break;
    const span = byKey.get(`${summary.traceId}:${summary.spanId}`);
    if (!span || !hasFullPayload(span)) continue;
    const size = new TextEncoder().encode(JSON.stringify(span)).byteLength;
    if (bytes + size > MAX_REUSABLE_SPAN_DETAIL_BYTES) continue;
    bytes += size;
    selected.push(span);
  }
  return selected;
}

/**
 * The outline tier retains the raw payload only for GenAI-semantic spans. A
 * hydrated span that decoded its raw JSON has attributes or events; a
 * projection-only span has neither and must be fetched in full on demand.
 */
function hasFullPayload(span: OTelSpan): boolean {
  return Object.keys(span.attributes).length > 0 || span.events.length > 0;
}

function traceOverviewSummaryFromRow(row: TraceSummary): TraceOverviewSummary {
  const startMs = row.root_span_started_at ?? row.started_at;
  const endMs = row.finished_at ?? startMs;
  return {
    traceId: row.trace_id,
    rootSpanId: row.root_span_id,
    rootSpanName: row.root_span_name,
    startMs,
    endMs,
    durationMs: row.duration_ms ?? Math.max(0, endMs - startMs),
    spanCount: row.span_count,
    errorSpanCount: row.error_span_count,
    totalCostUsd: row.total_cost_usd,
    environment: row.environments[0] ?? null,
    modelId: row.models[0] ?? null,
    providerName: row.providers[0] ?? null,
    spanType: row.types[0] ?? null,
    userId: row.user_id,
    conversationId: row.conversation_id,
    inputPreview: row.input_preview,
    outputPreview: row.output_preview,
  };
}

function clampInt(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value!));
}
