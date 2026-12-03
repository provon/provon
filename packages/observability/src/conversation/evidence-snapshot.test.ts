import { describe, expect, it, vi } from 'vitest';

import type { ConversationActivity } from './evidence-query-service.js';
import type { BlobBody, BlobPutInput } from '../blob-store.js';
import type { ConversationEvidenceQueryService } from './evidence-query-service.js';
import type { ConversationTrajectoryEvidence } from './trajectory.js';
import {
  BlobConversationEvidenceSnapshotRepository,
  ConversationEvidenceSnapshotMaterializer,
  conversationEvidenceSnapshotRef,
  conversationEvidenceSnapshotRevision,
} from './evidence-snapshot.js';

const TEST_PROJECT_ID = 'protest';

function recordingBlobStore() {
  const writes = new Map<string, BlobBody>();
  const put = vi.fn(async (input: BlobPutInput) => {
    writes.set(input.key, input.body);
    return {
      key: input.key,
      sizeBytes:
        typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body.byteLength,
      contentHash: 'stub-content-hash',
    };
  });
  const get = vi.fn(async (key: string) => writes.get(key) ?? null);
  return { store: { put, get }, put, get };
}

describe('ConversationEvidenceSnapshotMaterializer', () => {
  it('materializes one bounded snapshot and reuses it across consumers', async () => {
    const queryService = evidenceQueryService();
    const repository = new BlobConversationEvidenceSnapshotRepository(recordingBlobStore().store);
    const materializer = new ConversationEvidenceSnapshotMaterializer({
      queryService,
      repository,
      clock: () => 300,
    });
    const activity = conversationActivity();
    const revision = conversationEvidenceSnapshotRevision({
      conversationId: activity.conversationId,
      activityWatermark: activity.lastActivityAt,
    });
    const ref = conversationEvidenceSnapshotRef({
      projectId: TEST_PROJECT_ID,
      conversationId: activity.conversationId,
      revision,
      timeMs: activity.lastActivityAt,
    });

    const first = await materializer.loadOrMaterialize(TEST_PROJECT_ID, activity, {
      ref,
      revision,
    });
    const second = await materializer.loadOrMaterialize(TEST_PROJECT_ID, activity, {
      ref,
      revision,
    });

    expect(first).toEqual(conversationTrajectory());
    expect(second).toEqual(first);
    expect(queryService.conversationTrajectoryEvidence).toHaveBeenCalledTimes(1);
  });

  it('skips persistence outside the byte budget without failing analysis', async () => {
    const repository = new BlobConversationEvidenceSnapshotRepository(recordingBlobStore().store, {
      maxBytes: 128,
    });
    const activity = conversationActivity();
    const revision = conversationEvidenceSnapshotRevision({
      conversationId: activity.conversationId,
      activityWatermark: activity.lastActivityAt,
    });
    const ref = conversationEvidenceSnapshotRef({
      projectId: TEST_PROJECT_ID,
      conversationId: activity.conversationId,
      revision,
      timeMs: activity.lastActivityAt,
    });
    const queryService = evidenceQueryService();
    const materializer = new ConversationEvidenceSnapshotMaterializer({
      queryService,
      repository,
    });

    await expect(
      materializer.loadOrMaterialize(TEST_PROJECT_ID, activity, { ref, revision }),
    ).resolves.toEqual(conversationTrajectory());
    await expect(
      materializer.loadOrMaterialize(TEST_PROJECT_ID, activity, { ref, revision }),
    ).resolves.toEqual(conversationTrajectory());
    expect(queryService.conversationTrajectoryEvidence).toHaveBeenCalledTimes(2);
  });
});

function evidenceQueryService(): ConversationEvidenceQueryService {
  return {
    conversationRefsForTraces: vi.fn(async () => []),
    listConversationActivities: vi.fn(async () => ({ items: [], nextCursor: null })),
    conversationActivity: vi.fn(async () => conversationActivity()),
    conversationTrajectoryEvidence: vi.fn(async () => [conversationTrajectory()]),
  };
}

function conversationActivity(): ConversationActivity {
  return {
    conversationId: 'conversation-1',
    firstActivityAt: 100,
    lastActivityAt: 200,
    traceCount: 1,
    sampleTraceIds: ['trace-1'],
  };
}

function conversationTrajectory(): ConversationTrajectoryEvidence {
  return {
    version: 'conversation-trajectory-v2',
    conversationId: 'conversation-1',
    traceIds: ['trace-1'],
    rootEventIds: [],
    startedAt: 100,
    finishedAt: 200,
    events: [],
    goal: null,
    terminal: { state: 'completed', finalAnswer: null },
    coverage: {
      sampledEventCount: 0,
      totalEventCount: 0,
      omittedEventCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
    feedback: [],
  };
}
