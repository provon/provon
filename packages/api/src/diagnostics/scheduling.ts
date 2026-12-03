import { hashConversationActivitySnapshotKey } from '@provon/diagnostics/identities';
import type {
  ConversationActivityCursor,
  ConversationTraceRef,
} from '@provon/observability/conversation/evidence-query-service';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import { normalizeIds } from './tasks.js';

/** Bounded fan-out for per-conversation coordination calls (DO RPC + queue send). */
const ENQUEUE_CONCURRENCY = 4;
/** Per-query cap on trace ids in one conversation-refs lookup. */
const TRACE_REF_QUERY_CHUNK = 200;

export interface ScheduledConversation {
  conversationId: string;
  lastActivityAt: number;
  traceIds: readonly string[];
  activitySnapshotKey: string;
  availableAt: number;
  now?: number;
}
export interface DiagnosticBackfillPageResult {
  scannedConversations: number;
  runsCreated: number;
  nextCursor: ConversationActivityCursor | null;
  completionReason: 'source_exhausted' | 'budget_exhausted' | null;
}

export async function scheduleDiagnosticConversations(input: {
  activity: Pick<ConversationEvidenceQueryService, 'conversationRefsForTraces'>;
  projectId: string;
  traceIds: readonly string[];
  inactivityDelayMs: number;
  now?: number;
  enqueue(activity: ScheduledConversation): Promise<{ created: boolean }>;
}): Promise<{ matchedConversations: number; runsCreated: number }> {
  const traceIds = normalizeIds(input.traceIds);
  if (traceIds.length === 0) return { matchedConversations: 0, runsCreated: 0 };
  const refs = (
    await mapWithConcurrency(
      chunksOf(traceIds, TRACE_REF_QUERY_CHUNK),
      ENQUEUE_CONCURRENCY,
      (chunk) => input.activity.conversationRefsForTraces(input.projectId, chunk),
    )
  ).flat();
  const conversations = aggregateConversationRefs(refs);
  const results = await mapWithConcurrency(
    [...conversations.entries()],
    ENQUEUE_CONCURRENCY,
    async ([conversationId, activity]) => {
      const traceIds = [...activity.traceIds].sort();
      return input.enqueue({
        conversationId,
        traceIds,
        lastActivityAt: activity.lastActivityAt,
        activitySnapshotKey: conversationActivitySnapshotKey({
          conversationId,
          lastActivityAt: activity.lastActivityAt,
          traceIds,
        }),
        availableAt: activity.lastActivityAt + input.inactivityDelayMs,
        ...(input.now !== undefined ? { now: input.now } : {}),
      });
    },
  );
  return {
    matchedConversations: conversations.size,
    runsCreated: results.filter((result) => result.created).length,
  };
}

export async function scanDiagnosticBackfillPage(input: {
  activity: Pick<ConversationEvidenceQueryService, 'listConversationActivities'>;
  projectId: string;
  window: { startMs: number; endMs: number };
  cursor?: ConversationActivityCursor | null;
  remainingConversations: number;
  now: number;
  enqueue(activity: ScheduledConversation): Promise<{ created: boolean }>;
}): Promise<DiagnosticBackfillPageResult> {
  const limit = Math.max(0, Math.min(input.remainingConversations, 25));
  if (limit === 0)
    return {
      scannedConversations: 0,
      runsCreated: 0,
      nextCursor: input.cursor ?? null,
      completionReason: 'budget_exhausted',
    };
  const page = await input.activity.listConversationActivities(input.projectId, input.window, {
    cursor: input.cursor ?? null,
    limit,
  });
  let runsCreated = 0;
  const enqueueResults = await mapWithConcurrency(
    page.items,
    ENQUEUE_CONCURRENCY,
    async (activity) => {
      const traceIds = normalizeIds(activity.sampleTraceIds);
      return input.enqueue({
        conversationId: activity.conversationId,
        lastActivityAt: activity.lastActivityAt,
        traceIds,
        activitySnapshotKey: conversationActivitySnapshotKey({
          conversationId: activity.conversationId,
          lastActivityAt: activity.lastActivityAt,
          traceIds,
        }),
        availableAt: input.now,
        now: input.now,
      });
    },
  );
  for (const result of enqueueResults) if (result.created) runsCreated += 1;
  return {
    scannedConversations: page.items.length,
    runsCreated,
    nextCursor: page.nextCursor,
    completionReason:
      page.nextCursor === null
        ? 'source_exhausted'
        : page.items.length >= input.remainingConversations
          ? 'budget_exhausted'
          : null,
  };
}

export function conversationActivitySnapshotKey(input: {
  conversationId: string;
  lastActivityAt: number;
  traceIds: readonly string[];
}): string {
  return hashConversationActivitySnapshotKey({
    conversationId: input.conversationId,
    lastActivityAt: input.lastActivityAt,
    traceIds: normalizeIds(input.traceIds),
  });
}

function aggregateConversationRefs(
  refs: readonly ConversationTraceRef[],
): Map<string, { lastActivityAt: number; traceIds: Set<string> }> {
  const conversations = new Map<string, { lastActivityAt: number; traceIds: Set<string> }>();
  for (const ref of refs) {
    const conversationId = ref.conversationId.trim();
    if (!conversationId) continue;
    const current = conversations.get(conversationId) ?? {
      lastActivityAt: ref.lastActivityAt,
      traceIds: new Set<string>(),
    };
    current.lastActivityAt = Math.max(current.lastActivityAt, ref.lastActivityAt);
    current.traceIds.add(ref.traceId);
    conversations.set(conversationId, current);
  }
  return conversations;
}

function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await map(values[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, () => worker()),
  );
  return results;
}
