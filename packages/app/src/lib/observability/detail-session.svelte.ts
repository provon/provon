/**
 * The page and drawer share one session. The anchor tree and conversation
 * window load independently and share already-loaded span evidence.
 */
import type { ApiClient } from '$lib/api/client';
import { getAgentTaskRunTrace } from '$lib/api/tasks';
import {
  getConversationDetailSubject,
  getSpan,
  getTraceDetailSubject,
  getTraceOverview,
  getTrajectoryContent,
  listConversationTrajectory,
  type TraceDetailSubjectWire,
} from '$lib/api/traces';
import type { ConversationTraceSpanGroup } from '@provon/observability/conversation/span-forest';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';
import type { ConversationTrajectoryTurn } from '@provon/observability/conversation/trajectory-read-model';
import {
  MAX_TRAJECTORY_CONTENT_REFS,
  trajectoryStepContentKey,
  type TrajectoryStepContent,
  type TrajectoryStepContentRef,
} from '@provon/observability/conversation/trajectory-outline';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { TraceListItem } from '$lib/api/observability-read-model';
import { traceListItemAdapter } from '$lib/observability/summary-adapter';
import { sortTrajectoryTurns } from '$lib/observability/trajectory-turns';
import type { TraceDetailViewMode } from '$lib/observability/trace-detail-view';

type ApiClientSource = ApiClient | (() => ApiClient);
interface TraceDetailTarget {
  mode: 'trace';
  traceId: string;
  startedAt?: number | null;
  conversationId?: string | null;
  anchorSpanId?: string | null;
  summary?: TraceListItem;
}

interface ConversationDetailTarget {
  mode: 'conversation';
  conversationId: string;
  anchorSpanId?: string | null;
  anchorTraceId?: string | null;
  summary?: TraceListItem;
}

interface TaskRunDetailTarget {
  mode: 'taskRun';
  taskId: string;
  runId: string;
}

type DetailTarget = TraceDetailTarget | ConversationDetailTarget | TaskRunDetailTarget;

const TREE_SPAN_PAGE_SIZE = 200;

/** Turn window size for previous/next paging. */
const DETAIL_TRAJECTORY_PAGE_SIZE = 25;
/**
 * The first trajectory request only hydrates the traces needed for this page.
 */
const DETAIL_TRAJECTORY_INITIAL_PAGE_SIZE = 10;

function spanDetailCacheKey(traceId: string | null, spanId: string | null): string {
  return `${traceId ?? ''}:${spanId ?? ''}`;
}

/** Split refs into batches no larger than the server's per-request cap. */
function chunkRefs(refs: TrajectoryStepContentRef[], size: number): TrajectoryStepContentRef[][] {
  const batches: TrajectoryStepContentRef[][] = [];
  for (let start = 0; start < refs.length; start += size) {
    batches.push(refs.slice(start, start + size));
  }
  return batches;
}

function spanSummaryKey(summary: TraceSpanSummary): string {
  return `${summary.traceId}:${summary.spanId}`;
}

function trajectoryTurnKey(turn: ConversationTrajectoryTurn): string {
  const first = turn.steps[0]?.model_call;
  return first ? `${first.trace_id}:${first.span_id}` : `empty:${turn.turn_number}`;
}

function mergeSpanSummaries(
  current: readonly TraceSpanSummary[],
  incoming: readonly TraceSpanSummary[],
): TraceSpanSummary[] {
  const merged = new Map(current.map((summary) => [spanSummaryKey(summary), summary]));
  for (const summary of incoming) merged.set(spanSummaryKey(summary), summary);
  return [...merged.values()].sort(
    (left, right) =>
      left.startMs - right.startMs || spanSummaryKey(left).localeCompare(spanSummaryKey(right)),
  );
}

function mergeTraceGroups(
  current: readonly ConversationTraceSpanGroup[],
  incoming: readonly ConversationTraceSpanGroup[],
): ConversationTraceSpanGroup[] {
  const merged = new Map(current.map((group) => [group.traceId, group]));
  for (const group of incoming) merged.set(group.traceId, group);
  return [...merged.values()]
    .sort(
      (left, right) =>
        left.startedAt - right.startedAt || left.traceId.localeCompare(right.traceId),
    )
    .map((group, index) => ({ ...group, turnNumber: index + 1 }));
}

function mergeTrajectoryTurns(
  current: readonly ConversationTrajectoryTurn[],
  incoming: readonly ConversationTrajectoryTurn[],
): ConversationTrajectoryTurn[] {
  const merged = new Map(current.map((turn) => [trajectoryTurnKey(turn), turn]));
  for (const turn of incoming) merged.set(trajectoryTurnKey(turn), turn);
  return sortTrajectoryTurns([...merged.values()]).map((turn, index) => ({
    ...turn,
    turn_number: index + 1,
  }));
}

export function createTraceDetailSession(clientSource: ApiClientSource) {
  let target: DetailTarget | null = null;
  let subject: TraceDetailSubjectWire | null = $state(null);
  let trace: TraceListItem | null = $state(null);
  let conversationId: string | null = $state(null);
  let spanSummaries: TraceSpanSummary[] = $state([]);
  let traceGroups: ConversationTraceSpanGroup[] = $state([]);
  let totalSpanCount = $state(0);
  let spansTruncated = $state(false);
  let turns: ConversationTrajectoryTurn[] = $state([]);
  let trajectoryPrevCursor: string | null = $state(null);
  let trajectoryNextCursor: string | null = $state(null);

  let loadingSubject = $state(false);
  let subjectError: string | null = $state(null);
  let treeLoaded = false;
  let treeNextCursor: string | null = $state(null);
  let treePageError: string | null = $state(null);
  let loadingTreePage = $state(false);
  let treeRequest: AbortController | null = null;
  let conversationRequest: AbortController | null = null;
  let taskRunRequest: AbortController | null = null;

  let trajectoryLoading = $state(false);
  let trajectoryError: string | null = $state(null);
  let trajectoryLoadingPrev = $state(false);
  let trajectoryLoadingNext = $state(false);
  let trajectoryPrevError: string | null = $state(null);
  let trajectoryNextError: string | null = $state(null);

  let selectedSpanId: string | null = $state(null);
  let selectedSpanTraceId: string | null = $state(null);
  let spanDetailById = $state<Map<string, OTelSpan>>(new Map());
  let loadingSpanDetailId: string | null = $state(null);
  let spanDetailError: string | null = $state(null);

  let trajectoryPageRequest: AbortController | null = null;
  let spanDetailRequestKey = '';
  let spanDetailAbortController: AbortController | null = null;

  // --- Deferred trajectory content (the on-demand content tier) -------------
  // The subject only carries bounded message/operation outlines; full bodies
  // are resolved here by stable content ref, cached for the session, and
  // coalesced into chunked batches. At most one flush is in flight: refs that
  // arrive while a batch is loading (e.g. intersections fired during a fast
  // scroll) accumulate and drain in a single trailing flush, so scrolling can
  // never pile up dozens of parallel requests. A key is settled once cached or
  // failed; failed keys are retried only via retryFailedContent.
  let contentByKey = $state<Map<string, TrajectoryStepContent>>(new Map());
  let loadingContentKeys = $state<Set<string>>(new Set());
  let failedContentKeys = $state<Set<string>>(new Set());
  let contentError: string | null = $state(null);
  let pendingContentRefs = new Map<string, TrajectoryStepContentRef>();
  // Ref objects for keys that failed, retained so a manual retry can re-enqueue
  // them without re-parsing the wire key.
  let failedContentRefs = new Map<string, TrajectoryStepContentRef>();
  let contentFlushScheduled = false;
  let contentFlushInFlight = false;
  // Bumped only when the subject is replaced; in-flight batches from a prior
  // subject are discarded.
  let contentGeneration = 0;

  function client(): ApiClient {
    return typeof clientSource === 'function' ? clientSource() : clientSource;
  }

  async function openTrace(
    next: Omit<TraceDetailTarget, 'mode'>,
    view: TraceDetailViewMode,
  ): Promise<void> {
    close();
    target = { ...next, mode: 'trace' };
    trace = next.summary ?? null;
    await loadView(view);
  }

  async function openConversation(
    next: Omit<ConversationDetailTarget, 'mode'>,
    view: TraceDetailViewMode,
  ): Promise<void> {
    close();
    target = { ...next, mode: 'conversation' };
    trace = next.summary ?? null;
    await loadView(view);
  }

  async function openTaskRun(next: Omit<TaskRunDetailTarget, 'mode'>): Promise<void> {
    close();
    target = { ...next, mode: 'taskRun' };
    await loadTaskRunDetail();
  }

  function loadView(view: TraceDetailViewMode): Promise<void> {
    if (target?.mode === 'taskRun') return loadTaskRunDetail();
    if (target?.mode === 'conversation') return loadConversationDetail();
    return view === 'tree' ? loadTreePage() : loadConversation();
  }

  function applySubjectWindow(window: TraceDetailSubjectWire): void {
    const isTaskRun = target?.mode === 'taskRun';
    subject = window;
    trace = traceListItemAdapter.fromOverview(window.trace);
    conversationId = window.conversationId;
    spanSummaries = isTaskRun
      ? [...window.spanSummaries]
      : mergeSpanSummaries(spanSummaries, window.spanSummaries);
    traceGroups = window.traceGroups;
    totalSpanCount = isTaskRun
      ? Math.max(window.totalSpanCount, window.spanSummaries.length)
      : Math.max(totalSpanCount, window.totalSpanCount, spanSummaries.length);
    spansTruncated = isTaskRun ? window.spansTruncated : spansTruncated || window.spansTruncated;
    turns = sortTrajectoryTurns(window.turns);
    trajectoryPrevCursor = window.trajectoryPagination.prevCursor;
    trajectoryNextCursor = window.trajectoryPagination.nextCursor;
    seedSpanDetails(window.spanDetails);
    selectAnchorSpan();
  }

  async function loadTreePage(cursor?: string): Promise<void> {
    const current = target;
    if (!current || current.mode !== 'trace' || treeRequest || (treeLoaded && !cursor)) return;
    const controller = new AbortController();
    treeRequest = controller;
    if (cursor) {
      loadingTreePage = true;
      treePageError = null;
    } else {
      loadingSubject = spanSummaries.length === 0;
      subjectError = null;
    }
    try {
      const overview = await getTraceOverview(client(), current.traceId, {
        limit: TREE_SPAN_PAGE_SIZE,
        cursor: cursor ?? null,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      treeLoaded = true;
      trace = traceListItemAdapter.fromOverview(overview.summary);
      conversationId = overview.summary.conversationId;
      spanSummaries = mergeSpanSummaries(spanSummaries, overview.spanSummaries);
      treeNextCursor = overview.nextSpanCursor ?? null;
      totalSpanCount = Math.max(totalSpanCount, overview.totalSpanCount ?? 0, spanSummaries.length);
      if (!cursor) selectAnchorSpan();
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Failed to load trace spans.';
      if (cursor) treePageError = message;
      else if (!spanSummaries.length) subjectError = message;
    } finally {
      if (treeRequest === controller) {
        treeRequest = null;
        loadingSubject = false;
        loadingTreePage = false;
      }
    }
  }

  async function loadConversation(): Promise<void> {
    const current = target;
    if (!current || current.mode !== 'trace' || subject || conversationRequest) return;
    const controller = new AbortController();
    conversationRequest = controller;
    trajectoryLoading = true;
    trajectoryError = null;
    try {
      const window = await getTraceDetailSubject(client(), current.traceId, {
        anchorSpanId: current.anchorSpanId ?? undefined,
        trajectoryLimit: DETAIL_TRAJECTORY_INITIAL_PAGE_SIZE,
        anchorStartedAt: trace?.startedAt ?? current.startedAt,
        anchorConversationId: trace?.conversationId ?? current.conversationId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      applySubjectWindow(window);
    } catch (error) {
      if (!controller.signal.aborted) {
        trajectoryError = error instanceof Error ? error.message : 'Failed to load trajectory.';
      }
    } finally {
      if (conversationRequest === controller) {
        conversationRequest = null;
        trajectoryLoading = false;
      }
    }
  }

  async function loadTaskRunDetail(): Promise<void> {
    const current = target;
    if (!current || current.mode !== 'taskRun') return;
    if (subject || taskRunRequest) return;
    const controller = new AbortController();
    taskRunRequest = controller;
    loadingSubject = true;
    subjectError = null;
    try {
      const result = await getAgentTaskRunTrace(client(), current.taskId, current.runId, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || target !== current) return;
      if (result.subject) applySubjectWindow(result.subject);
    } catch (error) {
      if (controller.signal.aborted) return;
      subjectError = error instanceof Error ? error.message : 'Failed to load run telemetry.';
    } finally {
      if (taskRunRequest === controller) {
        taskRunRequest = null;
        loadingSubject = false;
      }
    }
  }

  async function loadConversationDetail(): Promise<void> {
    const current = target;
    if (!current || current.mode !== 'conversation' || subject || conversationRequest) return;
    const controller = new AbortController();
    conversationRequest = controller;
    loadingSubject = spanSummaries.length === 0;
    trajectoryLoading = true;
    trajectoryError = null;
    subjectError = null;
    try {
      const window = await getConversationDetailSubject(client(), current.conversationId, {
        anchorSpanId: current.anchorSpanId ?? undefined,
        anchorTraceId: current.anchorTraceId ?? undefined,
        trajectoryLimit: DETAIL_TRAJECTORY_INITIAL_PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      applySubjectWindow(window);
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : 'Failed to load session.';
        trajectoryError = message;
        subjectError = message;
      }
    } finally {
      if (conversationRequest === controller) {
        conversationRequest = null;
        trajectoryLoading = false;
        loadingSubject = false;
      }
    }
  }

  function selectAnchorSpan(): void {
    const current = target;
    if (!current || current.mode === 'taskRun') return;
    const anchorSpanId = current.anchorSpanId;
    if (!anchorSpanId || selectedSpanId !== null) return;
    const anchorTraceId =
      current.mode === 'trace'
        ? current.traceId
        : (subject?.anchor.traceId ?? current.anchorTraceId ?? null);
    if (anchorTraceId) selectSpan(anchorSpanId, anchorTraceId);
  }

  function loadMoreTreeSpans(): Promise<void> | undefined {
    if (treeNextCursor) return loadTreePage(treeNextCursor);
  }

  /**
   * Seed the selected-span cache from the subject's full payloads so a span
   * click inside the already-loaded page renders immediately. Spans the
   * outline tier could not fully hydrate stay absent and fall back to
   * `getSpan`.
   */
  function seedSpanDetails(details: readonly OTelSpan[] | undefined): void {
    if (!details || details.length === 0) return;
    const next = new Map(spanDetailById);
    for (const span of details) {
      next.set(spanDetailCacheKey(span.trace_id, span.span_id), span);
    }
    spanDetailById = next;
  }

  // --- Selected span detail -------------------------------------------------

  function selectSpan(spanId: string, traceIdParam?: string | null): void {
    // getSpan addresses a span within a trace; never fall back to the
    // conversation id, which may span several traces.
    const effectiveTraceId = traceIdParam ?? trace?.traceId ?? null;
    if (!effectiveTraceId) return;
    const cacheKey = spanDetailCacheKey(effectiveTraceId, spanId);
    if (
      loadingSpanDetailId === spanId &&
      selectedSpanTraceId === effectiveTraceId &&
      !spanDetailById.has(cacheKey)
    )
      return;
    spanDetailAbortController?.abort();
    spanDetailAbortController = null;
    selectedSpanId = spanId;
    selectedSpanTraceId = effectiveTraceId;
    spanDetailError = null;
    if (spanDetailById.has(cacheKey)) {
      loadingSpanDetailId = null;
      return;
    }
    const controller = new AbortController();
    spanDetailAbortController = controller;
    void loadSelectedSpanDetail(spanId, effectiveTraceId, controller);
  }

  function resetSelectedSpan(): void {
    spanDetailAbortController?.abort();
    spanDetailAbortController = null;
    selectedSpanId = null;
    selectedSpanTraceId = null;
    loadingSpanDetailId = null;
    spanDetailError = null;
    spanDetailRequestKey = '';
  }

  async function loadSelectedSpanDetail(
    spanId: string,
    effectiveTraceId: string,
    controller: AbortController,
  ): Promise<void> {
    const cacheKey = spanDetailCacheKey(effectiveTraceId, spanId);
    if (spanDetailById.has(cacheKey)) {
      if (spanDetailAbortController === controller) spanDetailAbortController = null;
      return;
    }
    const requestKey = `${effectiveTraceId}:${spanId}`;
    spanDetailRequestKey = requestKey;
    loadingSpanDetailId = spanId;
    spanDetailError = null;
    try {
      const summary = spanSummaries.find(
        (candidate) => candidate.traceId === effectiveTraceId && candidate.spanId === spanId,
      );
      const span = await getSpan(client(), effectiveTraceId, spanId, {
        signal: controller.signal,
        startedAt: summary?.startMs ?? null,
      });
      if (
        controller.signal.aborted ||
        spanDetailRequestKey !== requestKey ||
        selectedSpanId !== spanId ||
        selectedSpanTraceId !== effectiveTraceId
      ) {
        return;
      }
      const next = new Map(spanDetailById);
      next.set(cacheKey, span);
      spanDetailById = next;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        spanDetailRequestKey === requestKey &&
        selectedSpanId === spanId &&
        selectedSpanTraceId === effectiveTraceId
      ) {
        spanDetailError = error instanceof Error ? error.message : 'Failed to load span detail.';
      }
    } finally {
      if (spanDetailAbortController === controller) {
        spanDetailAbortController = null;
        loadingSpanDetailId = null;
      }
    }
  }

  // --- Trajectory paging (same-subject growth) ------------------------------

  async function loadTrajectoryPage(
    cursor: string | null,
    direction: 'prev' | 'next',
  ): Promise<void> {
    if (!conversationId || !cursor || trajectoryPageRequest) return;
    const controller = new AbortController();
    trajectoryPageRequest = controller;
    if (direction === 'prev') {
      trajectoryLoadingPrev = true;
      trajectoryPrevError = null;
    } else {
      trajectoryLoadingNext = true;
      trajectoryNextError = null;
    }
    trajectoryLoading = true;
    try {
      const page = await listConversationTrajectory(client(), conversationId, {
        cursor,
        limit: DETAIL_TRAJECTORY_PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const chronological = sortTrajectoryTurns(page.turns);
      turns = mergeTrajectoryTurns(turns, chronological);
      spanSummaries = mergeSpanSummaries(spanSummaries, page.spanSummaries);
      traceGroups = mergeTraceGroups(traceGroups, page.traceGroups);
      totalSpanCount = Math.max(totalSpanCount, spanSummaries.length);
      spansTruncated = spansTruncated || page.spansTruncated;
      if (direction === 'prev') {
        trajectoryPrevCursor = page.pagination?.prevCursor ?? null;
      } else {
        trajectoryNextCursor = page.pagination?.nextCursor ?? null;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Failed to load more turns.';
      if (direction === 'prev') trajectoryPrevError = message;
      else trajectoryNextError = message;
    } finally {
      if (trajectoryPageRequest === controller) {
        trajectoryPageRequest = null;
        trajectoryLoading = false;
        if (direction === 'prev') trajectoryLoadingPrev = false;
        else trajectoryLoadingNext = false;
      }
    }
  }

  // --- Deferred trajectory content ------------------------------------------

  function stepContentKey(traceId: string, spanId: string): string {
    return `${traceId}:${spanId}`;
  }

  /** Resolved content for a step, or null when not loaded yet. */
  function stepContent(traceId: string, spanId: string): TrajectoryStepContent | null {
    return contentByKey.get(stepContentKey(traceId, spanId)) ?? null;
  }

  function isContentLoading(traceId: string, spanId: string): boolean {
    return loadingContentKeys.has(stepContentKey(traceId, spanId));
  }

  function isContentFailed(traceId: string, spanId: string): boolean {
    return failedContentKeys.has(stepContentKey(traceId, spanId));
  }

  /**
   * Ensure the full messages of a step are loaded. Expanded steps call this on
   * render; requests are coalesced into chunked batches per microtask and
   * already-loaded, in-flight, or previously failed refs are skipped.
   */
  function ensureStepContent(ref: TrajectoryStepContentRef): void {
    requestContent([ref]);
  }

  function scheduleContentFlush(): void {
    if (contentFlushScheduled) return;
    contentFlushScheduled = true;
    queueMicrotask(() => {
      contentFlushScheduled = false;
      // A flush is already loading: leave the new refs pending and let its
      // trailing flush drain them in one batch when it settles.
      if (contentFlushInFlight) return;
      void flushContent();
    });
  }

  function requestContent(refs: TrajectoryStepContentRef[]): void {
    let enqueued = false;
    for (const ref of refs) {
      const key = trajectoryStepContentKey(ref);
      if (contentByKey.has(key) || loadingContentKeys.has(key) || failedContentKeys.has(key)) {
        continue;
      }
      pendingContentRefs.set(key, ref);
      enqueued = true;
    }
    if (enqueued) scheduleContentFlush();
  }

  async function flushContent(): Promise<void> {
    if (contentFlushInFlight || pendingContentRefs.size === 0) return;
    const refs = [...pendingContentRefs.values()];
    pendingContentRefs = new Map();
    const generation = contentGeneration;
    const batches = chunkRefs(refs, MAX_TRAJECTORY_CONTENT_REFS);
    const keys = new Set(refs.map(trajectoryStepContentKey));
    loadingContentKeys = new Set([...loadingContentKeys, ...keys]);
    contentFlushInFlight = true;
    try {
      // Batches are independent (pending is drained and in-flight keys skipped,
      // so no two batches share a ref); settle each on its own outcome.
      const outcomes = await Promise.allSettled(
        batches.map((batch) => getTrajectoryContent(client(), batch)),
      );
      if (generation !== contentGeneration) return;

      const merged = new Map(contentByKey);
      const nextFailedRefs = new Map(failedContentRefs);
      const failedKeys = new Set<string>();
      let firstError: string | null = null;
      outcomes.forEach((outcome, index) => {
        if (outcome.status === 'fulfilled') {
          for (const [key, entry] of Object.entries(outcome.value)) {
            merged.set(key, entry);
            nextFailedRefs.delete(key);
          }
          return;
        }
        const reason = outcome.reason;
        firstError ??= reason instanceof Error ? reason.message : 'Failed to load step content.';
        for (const ref of batches[index]!) {
          const key = trajectoryStepContentKey(ref);
          failedKeys.add(key);
          nextFailedRefs.set(key, ref);
        }
      });

      contentByKey = merged;
      failedContentRefs = nextFailedRefs;
      const nextFailed = new Set(failedContentKeys);
      for (const key of keys) {
        if (failedKeys.has(key)) nextFailed.add(key);
        else nextFailed.delete(key);
      }
      failedContentKeys = nextFailed;
      contentError = failedKeys.size > 0 ? firstError : null;

      const remaining = new Set(loadingContentKeys);
      for (const key of keys) remaining.delete(key);
      loadingContentKeys = remaining;
    } finally {
      if (generation === contentGeneration) {
        contentFlushInFlight = false;
        // Refs enqueued while this batch was in flight (e.g. fast scrolling)
        // drain together now, instead of having fired overlapping requests.
        if (pendingContentRefs.size > 0) scheduleContentFlush();
      } else {
        contentFlushInFlight = false;
      }
    }
  }

  /** Re-enqueue every key whose previous request failed (manual retry only). */
  function retryFailedContent(): void {
    if (failedContentKeys.size === 0) return;
    const refs = [...failedContentKeys]
      .map((key) => failedContentRefs.get(key))
      .filter((ref): ref is TrajectoryStepContentRef => ref !== undefined);
    failedContentRefs = new Map();
    failedContentKeys = new Set();
    contentError = null;
    requestContent(refs);
  }

  function resetContent(): void {
    contentGeneration += 1;
    contentFlushScheduled = false;
    contentFlushInFlight = false;
    pendingContentRefs = new Map();
    failedContentRefs = new Map();
    contentByKey = new Map();
    loadingContentKeys = new Set();
    failedContentKeys = new Set();
    contentError = null;
  }

  function close(): void {
    target = null;
    treeRequest?.abort();
    treeRequest = null;
    conversationRequest?.abort();
    conversationRequest = null;
    taskRunRequest?.abort();
    taskRunRequest = null;
    trajectoryPageRequest?.abort();
    trajectoryPageRequest = null;
    subject = null;
    trace = null;
    conversationId = null;
    spanSummaries = [];
    traceGroups = [];
    totalSpanCount = 0;
    spansTruncated = false;
    turns = [];
    trajectoryPrevCursor = null;
    trajectoryNextCursor = null;
    loadingSubject = false;
    subjectError = null;
    treeLoaded = false;
    treeNextCursor = null;
    treePageError = null;
    loadingTreePage = false;
    trajectoryLoading = false;
    trajectoryLoadingPrev = false;
    trajectoryLoadingNext = false;
    trajectoryError = null;
    trajectoryPrevError = null;
    trajectoryNextError = null;
    resetSelectedSpan();
    spanDetailById = new Map();
    resetContent();
  }

  return {
    get subject() {
      return subject;
    },
    get trace() {
      return trace;
    },
    get conversationId() {
      return conversationId;
    },
    get spanSummaries() {
      return spanSummaries;
    },
    get totalSpanCount() {
      return totalSpanCount;
    },
    get traceGroups() {
      return traceGroups;
    },
    get spansTruncated() {
      return spansTruncated;
    },
    get turns() {
      return turns;
    },
    get trajectoryPrevCursor() {
      return trajectoryPrevCursor;
    },
    get trajectoryNextCursor() {
      return trajectoryNextCursor;
    },
    get loadingSubject() {
      return loadingSubject;
    },
    get subjectError() {
      return subjectError;
    },
    get treeHasMoreSpans() {
      return treeNextCursor !== null;
    },
    get treePageError() {
      return treePageError;
    },
    get loadingTreePage() {
      return loadingTreePage;
    },
    get trajectoryLoading() {
      return trajectoryLoading;
    },
    get trajectoryError() {
      return trajectoryError;
    },
    get trajectoryLoadingPrev() {
      return trajectoryLoadingPrev;
    },
    get trajectoryLoadingNext() {
      return trajectoryLoadingNext;
    },
    get trajectoryPrevError() {
      return trajectoryPrevError;
    },
    get trajectoryNextError() {
      return trajectoryNextError;
    },
    get selectedSpanId() {
      return selectedSpanId;
    },
    get selectedSpanTraceId() {
      return selectedSpanTraceId;
    },
    get selectedSpan() {
      if (!selectedSpanId) return null;
      const key = spanDetailCacheKey(selectedSpanTraceId, selectedSpanId);
      return spanDetailById.get(key) ?? null;
    },
    get loadingSelectedSpan() {
      if (!selectedSpanId) return false;
      const key = spanDetailCacheKey(selectedSpanTraceId, selectedSpanId);
      return Boolean(loadingSpanDetailId === selectedSpanId && !spanDetailById.has(key));
    },
    get selectedSpanError() {
      return spanDetailError;
    },
    stepContent,
    isContentLoading,
    isContentFailed,
    get contentError() {
      return contentError;
    },
    get hasFailedContent() {
      return failedContentKeys.size > 0;
    },
    ensureStepContent,
    retryFailedContent,
    openTrace,
    openConversation,
    openTaskRun,
    loadView,
    loadMoreTreeSpans,
    seedSpanDetails,
    selectSpan,
    loadTrajectoryPage,
    close,
  };
}
