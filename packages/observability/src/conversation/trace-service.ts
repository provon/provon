import type { OTelSpan } from '@provon/telemetry-schema';
import { continuationInputDelta, isMessagePrefix } from './message-continuity.js';
import type { TelemetrySummaryQueryService } from '../trace-summary/query-service.js';
import type {
  BudgetedSpanResult,
  SpanBudget,
  SpanPayloadTier,
  TracePayloadReader,
} from '../trace/store.js';
import { projectConversationTrace, projectForegroundInferenceCalls } from './trace-projection.js';
import type {
  ConversationTraceCursor,
  ConversationTracePage,
  ConversationTraceSnapshot,
  InferenceCallSnapshot,
  ListConversationTracesOptions,
} from './trace-snapshot.js';
import type {
  ConversationTrajectoryCursor,
  ConversationTrajectoryPage,
  ConversationTrajectoryStep,
  ConversationTrajectoryTurn,
  ListConversationTrajectoryOptions,
} from './trajectory-read-model.js';
import type { TraceRangeBounds, TraceSummary } from '../trace-summary/query-service.js';
import {
  messageOutline,
  modelCallOutlineFromSnapshot,
  operationOutlineFromSummary,
} from './trajectory-outline.js';
import type { JsonValue } from '@provon/telemetry-schema';
import { buildConversationSpanForest } from './span-forest.js';
import { CONVERSATION_TRACE_PAGE_SPAN_BUDGET, TRAJECTORY_PAGE_SPAN_BUDGET } from './span-budget.js';

export interface ConversationTraceDependencies {
  summaryQueryService: TelemetrySummaryQueryService;
  tracePayloadReader: TracePayloadReader;
}

const TRACE_READ_BATCH_SIZE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Time padding around a trace window used to prune warehouse partitions.
 * Kept generous: the bound is a performance hint, never a correctness filter
 * for the turns the caller asked to see.
 */
const CONVERSATION_WINDOW_MS = 30 * DAY_MS;
/** A row this close to a range boundary may have more neighbours outside it. */
const RANGE_BOUNDARY_TOLERANCE_MS = 60 * 60 * 1000;

/**
 * How many trace rows to fetch in each direction (older / newer) when
 * scoping a trajectory page. A trajectory turn usually spans one to a
 * handful of model calls, and a trace may carry several turns, so
 * fetching 2× the turn page size gives enough headroom for a centered
 * page without loading every trace and span in the conversation.
 */
const TRAJECTORY_TRACE_FETCH_LIMIT = 100;

/**
 * Thrown when an `anchorTraceId` does not resolve to a trace belonging to
 * the requested conversation. The API route layer translates this to HTTP 409.
 */
export class AnchorTraceNotFoundError extends Error {
  readonly anchorTraceId: string;
  readonly conversationId: string;

  constructor(anchorTraceId: string, conversationId: string) {
    super(`anchor trace ${anchorTraceId} not found in conversation ${conversationId}`);
    this.name = 'AnchorTraceNotFoundError';
    this.anchorTraceId = anchorTraceId;
    this.conversationId = conversationId;
  }
}

export async function listConversationTraces(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationId: string,
  opts: ListConversationTracesOptions = {},
): Promise<ConversationTracePage> {
  if (opts.anchorTraceId) {
    return listConversationTracesWithAnchor(stores, projectId, conversationId, opts);
  }
  return listConversationTracesWithoutAnchor(stores, projectId, conversationId, opts);
}

/**
 * The trace rows that can contribute to a single trajectory page, scoped
 * around an anchor trace or a trajectory cursor. `hasMoreOlder` /
 * `hasMoreNewer` record whether traces exist beyond the scope boundary so
 * that pagination cursors are correct even when the scope does not contain
 * the full conversation.
 */
export interface TrajectoryTraceScope {
  rows: TraceSummary[];
  /** Full anchor row returned by the same window query, when scoped by anchor. */
  anchorRow?: TraceSummary;
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
}

/** Minimal anchor identity already known by a caller (for example a list row). */
export interface TraceAnchorHint {
  startedAt: number;
  traceId: string;
}

/**
 * Collect the trace rows that can contribute to a trajectory page, scoped
 * around an anchor trace or a trajectory cursor. Replaces the previous
 * full-conversation scan with bounded two-direction fetches identical in
 * spirit to `listConversationTracesWithAnchor`.
 */
export async function collectTrajectoryTraceScope(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationId: string,
  opts: {
    anchorTraceId?: string;
    /** Already-resolved anchor row; avoids a second warehouse lookup. */
    anchorRow?: TraceSummary;
    /** Anchor identity supplied by a caller that already has the list row. */
    anchorHint?: TraceAnchorHint;
    cursor?: ConversationTrajectoryCursor;
    /** Trace-row headroom used to discover the requested turn page. */
    traceLimit?: number;
    /** Absolute bounds used to prune warehouse partitions. */
    range?: TraceRangeBounds;
  },
): Promise<TrajectoryTraceScope> {
  const conversationFilter = conversationIdFilter(conversationId);
  const traceLimit = Math.max(
    1,
    Math.min(TRAJECTORY_TRACE_FETCH_LIMIT, opts.traceLimit ?? TRAJECTORY_TRACE_FETCH_LIMIT),
  );

  if (opts.anchorTraceId) {
    return collectTrajectoryScopeForAnchor(
      stores,
      projectId,
      conversationFilter,
      opts.anchorTraceId,
      conversationId,
      traceLimit,
      opts.anchorRow,
      opts.anchorHint,
      opts.range,
    );
  }
  if (opts.cursor) {
    return collectTrajectoryScopeForCursor(
      stores,
      projectId,
      conversationFilter,
      opts.cursor,
      traceLimit,
      opts.range,
    );
  }

  // No anchor, no cursor: return the newest traces (most recent turns).
  const newest = await stores.summaryQueryService.listTraces(projectId, {
    limit: traceLimit + 1,
    filters: [conversationFilter],
    ...(opts.range ? { range: opts.range } : {}),
  });
  const hasMoreOlder = newest.length > traceLimit;
  const rows = newest.slice(0, traceLimit).sort(compareTraceSummariesChronologically);
  return { rows, hasMoreOlder, hasMoreNewer: false };
}

async function collectTrajectoryScopeForAnchor(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationFilter: ReturnType<typeof conversationIdFilter>,
  anchorTraceId: string,
  conversationId: string,
  traceLimit: number,
  providedAnchorRow?: TraceSummary,
  providedAnchorHint?: TraceAnchorHint,
  providedRange?: TraceRangeBounds,
): Promise<TrajectoryTraceScope> {
  let anchorKey: TraceAnchorHint | undefined;
  if (providedAnchorRow) {
    anchorKey = { startedAt: providedAnchorRow.started_at, traceId: providedAnchorRow.trace_id };
  } else if (providedAnchorHint) {
    anchorKey = providedAnchorHint;
  } else {
    const located = await locateConversationTrace(
      stores,
      projectId,
      conversationFilter,
      anchorTraceId,
    );
    anchorKey = located ? { startedAt: located.started_at, traceId: located.trace_id } : undefined;
  }
  if (!anchorKey) throw new AnchorTraceNotFoundError(anchorTraceId, conversationId);
  const range = providedRange ?? conversationWindowRange(anchorKey.startedAt);

  const rows = await stores.summaryQueryService.listTraces(projectId, {
    limit: traceLimit * 2 + 3,
    anchorWindow: {
      startedAt: anchorKey.startedAt,
      traceId: anchorKey.traceId,
      olderLimit: traceLimit,
      newerLimit: traceLimit,
    },
    filters: [conversationFilter],
    range,
  });
  const windowAnchor = rows.find((row) => row.trace_id === anchorTraceId);
  if (!windowAnchor) throw new AnchorTraceNotFoundError(anchorTraceId, conversationId);

  const older = rows
    .filter((row) => isTraceBefore(row, windowAnchor))
    .sort(compareTraceSummariesNewestFirst);
  const newer = rows
    .filter((row) => isTraceAfter(row, windowAnchor))
    .sort(compareTraceSummariesOldestFirst);
  const hasMoreOlder = older.length > traceLimit || reachesRangeStart(older, range);
  const hasMoreNewer = newer.length > traceLimit || reachesRangeEnd(newer, range);

  const merged = new Map<string, TraceSummary>();
  for (const row of older.slice(0, traceLimit)) merged.set(row.trace_id, row);
  merged.set(windowAnchor.trace_id, windowAnchor);
  for (const row of newer.slice(0, traceLimit)) merged.set(row.trace_id, row);
  const selected = [...merged.values()].sort(compareTraceSummariesChronologically);
  return { rows: selected, anchorRow: windowAnchor, hasMoreOlder, hasMoreNewer };
}

async function collectTrajectoryScopeForCursor(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationFilter: ReturnType<typeof conversationIdFilter>,
  cursor: ConversationTrajectoryCursor,
  traceLimit: number,
  providedRange?: TraceRangeBounds,
): Promise<TrajectoryTraceScope> {
  const range = providedRange ?? conversationWindowRange(cursor.startedAt);
  const direction = cursor.direction;
  // One warehouse query returns the cursor trace plus the closest traces on
  // the side the cursor pages toward. The anchor row also proves the cursor
  // still belongs to the conversation, replacing the separate lookup.
  const rows = await stores.summaryQueryService.listTraces(projectId, {
    limit: traceLimit * 2 + 3,
    anchorWindow: {
      startedAt: cursor.startedAt,
      traceId: cursor.traceId,
      olderLimit: direction === 'before' ? traceLimit : 0,
      newerLimit: direction === 'after' ? traceLimit : 0,
    },
    filters: [conversationFilter],
    range,
  });
  const cursorRow = rows.find((row) => row.trace_id === cursor.traceId);
  if (!cursorRow) throw new InvalidTrajectoryCursorError();

  if (direction === 'before') {
    const older = rows
      .filter((row) => isTraceBefore(row, cursorRow))
      .sort(compareTraceSummariesNewestFirst);
    const hasMoreOlder = older.length > traceLimit || reachesRangeStart(older, range);
    const merged = new Map<string, TraceSummary>();
    for (const row of older.slice(0, traceLimit)) merged.set(row.trace_id, row);
    merged.set(cursorRow.trace_id, cursorRow);
    const selected = [...merged.values()].sort(compareTraceSummariesChronologically);
    // A 'before' cursor originates from a newer page's prevCursor, so newer
    // turns exist beyond the cursor boundary.
    return { rows: selected, hasMoreOlder, hasMoreNewer: true };
  }

  const newer = rows
    .filter((row) => isTraceAfter(row, cursorRow))
    .sort(compareTraceSummariesOldestFirst);
  const hasMoreNewer = newer.length > traceLimit || reachesRangeEnd(newer, range);
  const merged = new Map<string, TraceSummary>();
  merged.set(cursorRow.trace_id, cursorRow);
  for (const row of newer.slice(0, traceLimit)) merged.set(row.trace_id, row);
  const selected = [...merged.values()].sort(compareTraceSummariesChronologically);
  // An 'after' cursor originates from an older page's nextCursor.
  return { rows: selected, hasMoreOlder: true, hasMoreNewer };
}

async function locateConversationTrace(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationFilter: ReturnType<typeof conversationIdFilter>,
  traceId: string,
): Promise<TraceSummary | undefined> {
  const rows = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    traceIds: [traceId],
    filters: [conversationFilter],
  });
  return rows[0];
}

function conversationWindowRange(startedAt: number): TraceRangeBounds {
  return {
    startMs: startedAt - CONVERSATION_WINDOW_MS,
    endMs: startedAt + CONVERSATION_WINDOW_MS,
  };
}

function isTraceBefore(
  row: Pick<TraceSummary, 'started_at' | 'trace_id'>,
  anchor: Pick<TraceSummary, 'started_at' | 'trace_id'>,
): boolean {
  return (
    row.started_at < anchor.started_at ||
    (row.started_at === anchor.started_at && row.trace_id < anchor.trace_id)
  );
}

function isTraceAfter(
  row: Pick<TraceSummary, 'started_at' | 'trace_id'>,
  anchor: Pick<TraceSummary, 'started_at' | 'trace_id'>,
): boolean {
  return (
    row.started_at > anchor.started_at ||
    (row.started_at === anchor.started_at && row.trace_id > anchor.trace_id)
  );
}

function compareTraceSummariesNewestFirst(left: TraceSummary, right: TraceSummary): number {
  return right.started_at - left.started_at || right.trace_id.localeCompare(left.trace_id);
}

function compareTraceSummariesOldestFirst(left: TraceSummary, right: TraceSummary): number {
  return left.started_at - right.started_at || left.trace_id.localeCompare(right.trace_id);
}

function reachesRangeStart(
  rowsNewestFirst: readonly TraceSummary[],
  range: TraceRangeBounds,
): boolean {
  const oldest = rowsNewestFirst.at(-1);
  return Boolean(oldest && oldest.started_at <= range.startMs + RANGE_BOUNDARY_TOLERANCE_MS);
}

function reachesRangeEnd(
  rowsOldestFirst: readonly TraceSummary[],
  range: TraceRangeBounds,
): boolean {
  const newest = rowsOldestFirst.at(-1);
  return Boolean(newest && newest.started_at >= range.endMs - RANGE_BOUNDARY_TOLERANCE_MS);
}

function compareTraceSummariesChronologically(left: TraceSummary, right: TraceSummary): number {
  return left.started_at - right.started_at || left.trace_id.localeCompare(right.trace_id);
}

export interface TrajectoryWindowReadOptions {
  limit: number;
  cursor?: ConversationTrajectoryCursor;
  anchorTraceId?: string;
  anchorSpanId?: string;
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
  budget: SpanBudget;
  payloadTier?: SpanPayloadTier;
  signal?: AbortSignal;
}

export interface TrajectoryWindowReadResult {
  page: ConversationTrajectoryPage;
  /** Spans hydrated for the page, shared with the detail span-detail cache. */
  spans: readonly OTelSpan[];
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
}

/**
 * Hydrate and project one trajectory page from a scoped trace window.
 *
 * The initial pass hydrates only the traces most likely to appear on the page
 * (the anchor plus its closest neighbours on the dominant side). Traces that
 * fall outside the projected page stay unhydrated, which is what keeps a
 * 50-trace window from reading 50 traces' spans when the page only needs ten.
 * If the first pass cannot fill the page, the remaining scoped traces are
 * hydrated once more and the page is reprojected.
 */
export async function readTrajectoryWindowPage(
  stores: ConversationTraceDependencies,
  projectId: string,
  traceRows: readonly TraceSummary[],
  opts: TrajectoryWindowReadOptions,
): Promise<TrajectoryWindowReadResult> {
  const anchorTraceId =
    opts.anchorTraceId ?? opts.cursor?.traceId ?? traceRows.at(-1)?.trace_id ?? null;
  const initial = selectHydrationWindow(traceRows, anchorTraceId, opts.limit);
  const first = await hydrateWindowRows(stores, projectId, initial.rows, opts);
  let spans: OTelSpan[] = [...first.spans];
  let spansTruncated = first.truncated;
  let hasMoreOlder = opts.hasMoreOlder || initial.omittedOlder > 0;
  let hasMoreNewer = opts.hasMoreNewer || initial.omittedNewer > 0;
  let page = projectWindowPage(traceRows, spans, opts, {
    hasMoreOlder,
    hasMoreNewer,
    spansTruncated,
  });

  const remainingBudget = Math.max(0, opts.budget.maxSpans - spans.length);
  if (
    page.turns.length < opts.limit &&
    initial.remaining.length > 0 &&
    !spansTruncated &&
    remainingBudget > 0
  ) {
    const second = await hydrateWindowRows(stores, projectId, initial.remaining, {
      ...opts,
      budget: { maxSpans: remainingBudget },
    });
    spans = [...spans, ...second.spans];
    spansTruncated = second.truncated;
    hasMoreOlder = opts.hasMoreOlder;
    hasMoreNewer = opts.hasMoreNewer;
    page = projectWindowPage(traceRows, spans, opts, {
      hasMoreOlder,
      hasMoreNewer,
      spansTruncated,
    });
  }

  return { page, spans, hasMoreOlder, hasMoreNewer };
}

interface HydrationWindow {
  rows: TraceSummary[];
  remaining: TraceSummary[];
  omittedOlder: number;
  omittedNewer: number;
}

function selectHydrationWindow(
  traceRows: readonly TraceSummary[],
  anchorTraceId: string | null,
  limit: number,
): HydrationWindow {
  if (traceRows.length === 0) {
    return { rows: [], remaining: [], omittedOlder: 0, omittedNewer: 0 };
  }
  const anchorIndex = anchorTraceId
    ? traceRows.findIndex((row) => row.trace_id === anchorTraceId)
    : -1;
  if (anchorIndex < 0) {
    return { rows: [...traceRows], remaining: [], omittedOlder: 0, omittedNewer: 0 };
  }
  const target = Math.max(1, Math.floor(limit));
  const anchor = traceRows[anchorIndex]!;
  const older = traceRows.slice(0, anchorIndex);
  const newer = traceRows.slice(anchorIndex + 1);

  let olderCount: number;
  let newerCount: number;
  if (older.length === 0) {
    olderCount = 0;
    newerCount = Math.min(newer.length, target);
  } else if (newer.length === 0) {
    olderCount = Math.min(older.length, target);
    newerCount = 0;
  } else {
    olderCount = Math.min(older.length, Math.ceil(target / 2));
    newerCount = Math.min(newer.length, target - olderCount);
    if (olderCount + newerCount < target) {
      olderCount = Math.min(older.length, target - newerCount);
    }
  }

  const remainingOlder = older.slice(0, older.length - olderCount);
  const remainingNewer = newer.slice(newerCount);
  return {
    rows: [...older.slice(older.length - olderCount), anchor, ...newer.slice(0, newerCount)],
    remaining: [...remainingOlder, ...remainingNewer],
    omittedOlder: remainingOlder.length,
    omittedNewer: remainingNewer.length,
  };
}

async function hydrateWindowRows(
  stores: ConversationTraceDependencies,
  projectId: string,
  rows: readonly TraceSummary[],
  opts: TrajectoryWindowReadOptions,
): Promise<BudgetedSpanResult> {
  const traceIds = [...new Set(rows.map((row) => row.trace_id))];
  if (traceIds.length === 0) return { spans: [], truncated: false };
  const range = spanRangeForRows(rows);
  return stores.tracePayloadReader.listTraceSpansForTraceIds(projectId, traceIds, {
    signal: opts.signal,
    payloadTier: opts.payloadTier ?? 'outline',
    budget: opts.budget,
    priorityTraceId: opts.anchorTraceId ?? opts.cursor?.traceId,
    ...(range ? { range } : {}),
  });
}

function projectWindowPage(
  traceRows: readonly TraceSummary[],
  spans: readonly OTelSpan[],
  opts: TrajectoryWindowReadOptions,
  flags: { hasMoreOlder: boolean; hasMoreNewer: boolean; spansTruncated: boolean },
): ConversationTrajectoryPage {
  return projectTrajectoryPage(traceRows, groupSpansByTraceId(spans), {
    limit: opts.limit,
    cursor: opts.cursor,
    anchorTraceId: opts.anchorTraceId,
    anchorSpanId: opts.anchorSpanId,
    hasMoreOlder: flags.hasMoreOlder,
    hasMoreNewer: flags.hasMoreNewer,
    spansTruncated: flags.spansTruncated,
  });
}

function spanRangeForRows(rows: readonly TraceSummary[]): TraceRangeBounds | undefined {
  if (rows.length === 0) return undefined;
  let startMs = Infinity;
  let endMs = -Infinity;
  for (const row of rows) {
    startMs = Math.min(startMs, row.started_at);
    endMs = Math.max(endMs, row.finished_at ?? row.started_at);
  }
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return undefined;
  return { startMs: startMs - DAY_MS, endMs: endMs + DAY_MS };
}

export async function listConversationTrajectory(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationId: string,
  opts: ListConversationTrajectoryOptions = {},
): Promise<ConversationTrajectoryPage> {
  const limit = clampInt(opts.limit, TRACE_READ_BATCH_SIZE, TRACE_READ_BATCH_SIZE);

  // Collect only the traces that can contribute to this page, scoped
  // around the anchor or cursor. This avoids loading every trace and span
  // in the conversation.
  const scope = await collectTrajectoryTraceScope(stores, projectId, conversationId, {
    anchorTraceId: opts.anchorTraceId,
    cursor: opts.cursor,
    traceLimit: limit,
  });
  const { page } = await readTrajectoryWindowPage(stores, projectId, scope.rows, {
    limit,
    cursor: opts.cursor,
    anchorTraceId: opts.anchorTraceId,
    anchorSpanId: opts.anchorSpanId,
    hasMoreOlder: scope.hasMoreOlder,
    hasMoreNewer: scope.hasMoreNewer,
    budget: TRAJECTORY_PAGE_SPAN_BUDGET,
    signal: opts.signal,
  });
  return page;
}

/**
 * Pure trajectory projection over an already-scoped set of trace rows and their
 * hydrated spans. Consumed by the paginated trajectory route handler and the
 * fused detail subject resolver, so that the Tree forest and the Trajectory turns
 * are always derived from the exact same evidence window.
 *
 * It projects every scoped trace's foreground inference chain, merges them into
 * one chronological step stream, groups steps into user-visible turns, and then
 * selects one page either around a cursor or (the initial case) around an anchor.
 */
export function projectTrajectoryPage(
  traceRows: readonly TraceSummary[],
  spansByTraceId: ReadonlyMap<string, OTelSpan[]>,
  opts: {
    limit: number;
    cursor?: ConversationTrajectoryCursor;
    anchorTraceId?: string;
    anchorSpanId?: string;
    hasMoreOlder: boolean;
    hasMoreNewer: boolean;
    spansTruncated?: boolean;
  },
): ConversationTrajectoryPage {
  const trajectorySteps = traceRows
    .flatMap((row) =>
      projectForegroundInferenceCalls(row.trace_id, spansByTraceId.get(row.trace_id) ?? []),
    )
    .sort(compareInferenceCallsChronologically);
  const trajectoryTurns = groupTrajectoryTurns(trajectorySteps);
  const { limit } = opts;

  let pageStart: number;
  if (opts.cursor) {
    const cursorTurnIndex = trajectoryTurns.findIndex((turn) =>
      turn.steps.some((step) => compareTrajectoryStepToCursor(step.model_call, opts.cursor!) === 0),
    );
    if (cursorTurnIndex < 0) {
      throw new InvalidTrajectoryCursorError();
    }
    pageStart =
      opts.cursor.direction === 'before'
        ? Math.max(0, cursorTurnIndex - limit)
        : Math.min(trajectoryTurns.length, cursorTurnIndex + 1);
  } else {
    const anchorStepIndex = findAnchorInferenceCallIndex(
      trajectorySteps,
      opts.anchorTraceId,
      opts.anchorSpanId,
    );
    const anchorTurnIndex =
      anchorStepIndex < 0
        ? -1
        : trajectoryTurns.findIndex((turn) =>
            turn.steps.some(
              (step) =>
                step.model_call.trace_id === trajectorySteps[anchorStepIndex]!.trace_id &&
                step.model_call.span_id === trajectorySteps[anchorStepIndex]!.span_id,
            ),
          );
    pageStart =
      anchorTurnIndex < 0
        ? Math.max(0, trajectoryTurns.length - limit)
        : Math.max(
            0,
            Math.min(anchorTurnIndex - Math.floor(limit / 2), trajectoryTurns.length - limit),
          );
  }

  const pageTurns = trajectoryTurns.slice(pageStart, pageStart + limit);
  const pageTraceIds = new Set(
    pageTurns.flatMap((turn) => turn.steps.map((step) => step.model_call.trace_id)),
  );
  if (pageTraceIds.size === 0) {
    for (const row of traceRows) pageTraceIds.add(row.trace_id);
  } else {
    const requiredTraceId = opts.anchorTraceId ?? opts.cursor?.traceId;
    if (requiredTraceId) pageTraceIds.add(requiredTraceId);
  }
  const pageTraceRows = traceRows.filter((row) => pageTraceIds.has(row.trace_id));
  const pageSpans = pageTraceRows.flatMap((row) => spansByTraceId.get(row.trace_id) ?? []);
  const forest = buildConversationSpanForest(pageTraceRows, pageSpans);
  const firstStep = pageTurns[0]?.steps[0];
  const lastStep = pageTurns.at(-1)?.steps.at(-1);

  // A page has older turns when it does not start at the first turn of the
  // scoped set, or when the scope itself knows about older traces beyond it.
  const hasOlderTurns = pageStart > 0 || opts.hasMoreOlder;
  const hasNewerTurns = pageStart + pageTurns.length < trajectoryTurns.length || opts.hasMoreNewer;

  return {
    turns: pageTurns,
    traceGroups: forest.traceGroups,
    spanSummaries: forest.spanSummaries,
    totalSpanCount: forest.totalSpanCount,
    spansTruncated: opts.spansTruncated ?? false,
    pagination: {
      limit,
      prevCursor:
        hasOlderTurns && firstStep ? trajectoryCursorForStep(firstStep.model_call, 'before') : null,
      nextCursor:
        hasNewerTurns && lastStep ? trajectoryCursorForStep(lastStep.model_call, 'after') : null,
    },
  };
}

export class InvalidTrajectoryCursorError extends Error {
  constructor() {
    super('trajectory cursor does not resolve to a step in this conversation');
    this.name = 'InvalidTrajectoryCursorError';
  }
}

function groupTrajectoryTurns(
  steps: readonly InferenceCallSnapshot[],
): ConversationTrajectoryTurn[] {
  const turns: ConversationTrajectoryTurn[] = [];
  let previous: InferenceCallSnapshot | null = null;
  let currentTurn: ConversationTrajectoryTurn | null = null;
  let stepIndex = 0;
  for (const step of steps) {
    stepIndex += 1;
    const opensTurn = !currentTurn || addedUserMessageCount(previous, step) > 0;
    if (opensTurn) {
      const nextTurn: ConversationTrajectoryTurn = { turn_number: turns.length + 1, steps: [] };
      turns.push(nextTurn);
      currentTurn = nextTurn;
    }
    const deltaMessages = previous ? inputMessageDelta(previous, step) : [...step.input_messages];
    currentTurn!.steps.push(trajectoryStepOutline(stepIndex, step, previous, deltaMessages));
    previous = step;
  }
  return turns;
}

/**
 * Project one internal full-content inference snapshot into its bounded step
 * outline. The input delta is supplied by the caller because it depends on the
 * preceding foreground call, not on the snapshot alone.
 */
function trajectoryStepOutline(
  stepNumber: number,
  snapshot: InferenceCallSnapshot,
  previous: InferenceCallSnapshot | null,
  inputDelta: readonly JsonValue[],
): ConversationTrajectoryStep {
  return {
    step_number: stepNumber,
    model_call: modelCallOutlineFromSnapshot(snapshot),
    // Persist the conversation-order predecessor explicitly. It is not
    // `parent_span_id`: a conversation trajectory may continue in another trace,
    // while the content reader still needs both exact keys to derive this step's
    // newly introduced input without hydrating either complete trace.
    content_ref: {
      currentSpan: { traceId: snapshot.trace_id, spanId: snapshot.span_id },
      previousSpan: previous ? { traceId: previous.trace_id, spanId: previous.span_id } : null,
    },
    operations: snapshot.operations.map(operationOutlineFromSummary),
    input_messages: inputDelta.map(messageOutline),
    output_messages: snapshot.output_messages.map(messageOutline),
  };
}

function inputMessageDelta(
  previous: InferenceCallSnapshot,
  current: InferenceCallSnapshot,
): InferenceCallSnapshot['input_messages'] {
  return (
    continuationInputDelta(
      previous.input_messages,
      previous.output_messages,
      current.input_messages,
    ) ?? [...current.input_messages]
  );
}

function addedUserMessageCount(
  previous: InferenceCallSnapshot | null,
  current: InferenceCallSnapshot,
): number {
  if (!previous) return Math.max(1, userMessageCount(current.input_messages));
  const previousTranscript = [...previous.input_messages, ...previous.output_messages];
  if (isMessagePrefix(previousTranscript, current.input_messages)) {
    return userMessageCount(current.input_messages.slice(previousTranscript.length));
  }
  if (isMessagePrefix(previous.input_messages, current.input_messages)) {
    return Math.max(
      0,
      userMessageCount(current.input_messages) - userMessageCount(previous.input_messages),
    );
  }
  return Math.max(1, userMessageCount(current.input_messages));
}

function userMessageCount(messages: readonly unknown[]): number {
  return messages.filter(
    (message) =>
      message !== null &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      'role' in message &&
      typeof message.role === 'string' &&
      message.role.toLowerCase() === 'user',
  ).length;
}

function findAnchorInferenceCallIndex(
  inferenceCalls: readonly InferenceCallSnapshot[],
  traceId: string | undefined,
  spanId: string | undefined,
): number {
  if (!traceId) return -1;
  if (spanId) {
    const exact = inferenceCalls.findIndex(
      (inferenceCall) =>
        inferenceCall.trace_id === traceId &&
        (inferenceCall.span_id === spanId ||
          inferenceCall.operations.some((span) => span.span_id === spanId)),
    );
    if (exact >= 0) return exact;
  }
  // Without an explicit spanId the anchor is the first (oldest) model call
  // in the trace, so opening a trace starts at its beginning.
  return inferenceCalls.findIndex((inferenceCall) => inferenceCall.trace_id === traceId);
}

function trajectoryCursorForStep(
  inferenceCall: Pick<InferenceCallSnapshot, 'started_at' | 'trace_id' | 'span_id'>,
  direction: ConversationTrajectoryCursor['direction'],
): ConversationTrajectoryCursor {
  return {
    direction,
    startedAt: inferenceCall.started_at,
    traceId: inferenceCall.trace_id,
    spanId: inferenceCall.span_id,
  };
}

function compareTrajectoryStepToCursor(
  inferenceCall: Pick<InferenceCallSnapshot, 'started_at' | 'trace_id' | 'span_id'>,
  cursor: ConversationTrajectoryCursor,
): number {
  return (
    inferenceCall.started_at - cursor.startedAt ||
    inferenceCall.trace_id.localeCompare(cursor.traceId) ||
    inferenceCall.span_id.localeCompare(cursor.spanId)
  );
}

function compareInferenceCallsChronologically(
  left: InferenceCallSnapshot,
  right: InferenceCallSnapshot,
): number {
  return (
    left.started_at - right.started_at ||
    left.trace_id.localeCompare(right.trace_id) ||
    left.span_id.localeCompare(right.span_id)
  );
}

async function listConversationTracesWithoutAnchor(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationId: string,
  opts: ListConversationTracesOptions,
): Promise<ConversationTracePage> {
  const limit = clampInt(opts.limit, TRACE_READ_BATCH_SIZE, TRACE_READ_BATCH_SIZE);
  const traceRows = await stores.summaryQueryService.listTraces(projectId, {
    limit: limit + 1,
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
    ...(opts.range ? { range: opts.range } : {}),
    filters: [conversationIdFilter(conversationId)],
  });
  const hasMore = traceRows.length > limit;
  const pageTraceRows = hasMore ? traceRows.slice(0, limit) : traceRows;
  const hydrated = await stores.tracePayloadReader.listTraceSpansForTraceIds(
    projectId,
    pageTraceRows.map((row) => row.trace_id),
    { signal: opts.signal, budget: CONVERSATION_TRACE_PAGE_SPAN_BUDGET },
  );
  const spansByTraceId = groupSpansByTraceId(hydrated.spans);
  return {
    traces: pageTraceRows.map((row) =>
      projectConversationTrace(row, spansByTraceId.get(row.trace_id) ?? []),
    ),
    pagination: {
      limit,
      nextCursor: hasMore ? conversationTraceCursorFromSummary(pageTraceRows.at(-1)) : null,
      // Non-anchor pages only paginate forward (older).
      prevCursor: null,
      anchorIndex: null,
      // totalTraceCount is intentionally not computed on the hot list path.
      totalTraceCount: null,
    },
  };
}

/**
 * Anchor-centered paging.
 *
 * Strategy (two queries + one anchor lookup):
 *   1. Locate the anchor row via `traceIds` + conversationId filter.
 *   2. Query traces strictly older than the anchor using the existing
 *      descending cursor (cursor = anchor). These are the closest older
 *      traces because the cursor walks newest-first.
 *   3. Query the newest traces for the conversation (no cursor) and keep
 *      those >= the anchor in keyset order. When the anchor falls within
 *      the first `limit` rows we select the traces closest to the anchor
 *      so it lands near the middle; when there are more than `limit`
 *      newer traces we fall back to the newest `limit-1` plus the anchor.
 *
 * The merged page keeps the same descending (newest-first) order as the
 * non-anchor path; the frontend re-sorts chronologically anyway.
 *
 * `totalTraceCount` is downgraded to null: the TelemetrySummaryQueryService
 * interface has no count method and adding one would touch every
 * implementation. A future iteration can add a dedicated count query.
 */
async function listConversationTracesWithAnchor(
  stores: ConversationTraceDependencies,
  projectId: string,
  conversationId: string,
  opts: ListConversationTracesOptions,
): Promise<ConversationTracePage> {
  const limit = clampInt(opts.limit, TRACE_READ_BATCH_SIZE, TRACE_READ_BATCH_SIZE);
  const anchorTraceId = opts.anchorTraceId!;

  // 1. Locate the anchor.
  const anchorRows = await stores.summaryQueryService.listTraces(projectId, {
    limit: 1,
    traceIds: [anchorTraceId],
    filters: [conversationIdFilter(conversationId)],
  });
  const anchorRow = anchorRows[0];
  if (!anchorRow) {
    throw new AnchorTraceNotFoundError(anchorTraceId, conversationId);
  }
  const anchorCursor: ConversationTraceCursor = {
    startedAt: anchorRow.started_at,
    traceId: anchorRow.trace_id,
  };

  // 2-3. Once the anchor is known, the older (anchor cursor) and newest
  //      scopes are independent; fetch both remote warehouse queries in
  //      parallel to save one round-trip. Older over-fetches by one page
  //      size so we can both fill slack and detect more rows beyond scope.
  const [olderRows, newestRows] = await Promise.all([
    stores.summaryQueryService.listTraces(projectId, {
      limit: limit + 1,
      cursor: anchorCursor,
      filters: [conversationIdFilter(conversationId)],
    }),
    stores.summaryQueryService.listTraces(projectId, {
      limit,
      filters: [conversationIdFilter(conversationId)],
    }),
  ]);
  const newerAndAnchor = newestRows.filter(
    (row) =>
      row.started_at > anchorRow.started_at ||
      (row.started_at === anchorRow.started_at && row.trace_id >= anchorRow.trace_id),
  );
  const anchorIdxInNewer = newerAndAnchor.findIndex((row) => row.trace_id === anchorTraceId);

  // Target split: ceil(limit/2)-1 older, the rest newer (including anchor).
  const targetBefore = Math.ceil(limit / 2) - 1;

  let selectedNewerAndAnchor: TraceSummary[];
  let hasMoreNewer = false;

  if (anchorIdxInNewer >= 0) {
    // Anchor is within the newest `limit` rows. Pick the traces closest to
    // the anchor (i.e. the tail of newerAndAnchor up to and including it)
    // so the anchor sits near the middle of the merged page.
    const afterCount = limit - targetBefore - 1;
    const startIdx = Math.max(0, anchorIdxInNewer - afterCount);
    selectedNewerAndAnchor = newerAndAnchor.slice(startIdx, anchorIdxInNewer + 1);
    // Traces newer than the first selected row exist when we skipped some.
    hasMoreNewer = startIdx > 0;
  } else {
    // More than `limit` traces are newer than (or same-keyset-after) the
    // anchor. We cannot reach the anchor via the newest-only query, so fall
    // back to the newest `limit-1` rows plus the anchor from step 1. The
    // anchor lands at the oldest edge of the page; prevCursor stays null
    // because we include the absolute newest trace.
    selectedNewerAndAnchor = [...newestRows.slice(0, limit - 1), anchorRow];
    hasMoreNewer = false;
  }

  // 4. Select older traces, filling any slack left by the newer portion.
  const olderSlots = Math.max(0, limit - selectedNewerAndAnchor.length);
  const selectedOlder = olderRows.slice(0, Math.min(targetBefore, olderSlots));
  // If the newer portion was smaller than expected, use the slack for more
  // older rows (still capped by what we fetched).
  const remainingSlack = olderSlots - selectedOlder.length;
  const extraOlder =
    remainingSlack > 0
      ? olderRows.slice(selectedOlder.length, selectedOlder.length + remainingSlack)
      : [];
  const finalSelectedOlder = [...selectedOlder, ...extraOlder];

  // 5. Merge in descending order: newer+anchor first, then older.
  const pageRows = [...selectedNewerAndAnchor, ...finalSelectedOlder];

  // 6. Anchor index within the merged page.
  const anchorIndex = pageRows.findIndex((row) => row.trace_id === anchorTraceId);

  // 7. Cursors.
  // nextCursor (older direction): non-null when we did not select every
  // older row we fetched.
  const hasMoreOlder = olderRows.length > finalSelectedOlder.length;
  const nextCursor = hasMoreOlder ? conversationTraceCursorFromSummary(pageRows.at(-1)) : null;
  // prevCursor (newer direction): non-null when traces newer than the page's
  // first row exist.
  const prevCursor = hasMoreNewer ? conversationTraceCursorFromSummary(pageRows[0]) : null;

  // 8. Project trace snapshots (same hydration as the non-anchor path).
  const hydrated = await stores.tracePayloadReader.listTraceSpansForTraceIds(
    projectId,
    pageRows.map((row) => row.trace_id),
    { signal: opts.signal, budget: CONVERSATION_TRACE_PAGE_SPAN_BUDGET },
  );
  const spansByTraceId = groupSpansByTraceId(hydrated.spans);
  const traces: ConversationTraceSnapshot[] = pageRows.map((row) =>
    projectConversationTrace(row, spansByTraceId.get(row.trace_id) ?? []),
  );

  return {
    traces,
    pagination: {
      limit,
      nextCursor,
      prevCursor,
      anchorIndex: anchorIndex >= 0 ? anchorIndex : null,
      // Downgraded to null — see function doc comment.
      totalTraceCount: null,
    },
  };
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

function conversationTraceCursorFromSummary(
  row: { started_at: number; trace_id: string } | undefined,
): ConversationTraceCursor | null {
  return row ? { startedAt: row.started_at, traceId: row.trace_id } : null;
}

function clampInt(value: number | undefined, fallback: number, maximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(maximum, Math.floor(value!)));
}
