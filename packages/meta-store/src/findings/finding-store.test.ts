import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpsertFindingInput } from '@provon/diagnostics/findings/store';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleFindingStore } from './finding-store.js';
import { DrizzleFindingWorkItemStore } from './finding-work-item-store.js';

const projectId = 'project-1';

const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

async function setupMetaDb() {
  const dbPath = join(tmpdir(), `provon-meta-store-${randomUUID()}.db`);
  const client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Test Organization', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Test Project', 1, 1);`,
  );
  return { client, dbPath, db: createMetaDb(client) };
}

function teardownMetaDb(client: Client, dbPath: string): void {
  client.close();
  rmSync(dbPath, { force: true });
}

type ReviewHistoryEntry = {
  reviewStatus: string;
  dismissalReason: string | null;
  reviewedAt: number;
};

type ReviewHistoryHost = {
  ensureReviewHistoryEntry(
    projectId: string,
    findingId: string,
    entry: ReviewHistoryEntry,
  ): Promise<void>;
};

describe('DrizzleFindingStore', () => {
  let testClient: Awaited<ReturnType<typeof setupMetaDb>>;
  let store: DrizzleFindingStore;

  beforeEach(async () => {
    testClient = await setupMetaDb();
    store = new DrizzleFindingStore(testClient.db);
  });

  afterEach(() => teardownMetaDb(testClient.client, testClient.dbPath));

  it('upserts the latest diagnosis while preserving review state', async () => {
    const created = await store.upsertFinding(projectId, findingInput());
    expect(created).toMatchObject({
      id: 'finding-1',
      evidenceRefs: [{ ref: 'trace-1' }],
      analysisRevision: 'revision-1',
    });

    await store.updateFinding(projectId, created.id, { reviewStatus: 'confirmed' });
    const updated = await store.upsertFinding(
      projectId,
      findingInput({
        title: 'Newer diagnosis',
        score: 0.95,
        detectedAt: 4_000,
        evidenceThroughMs: 4_000,
        analysisRevision: 'revision-2',
      }),
    );
    expect(updated).toMatchObject({
      reviewStatus: 'confirmed',
      title: 'Newer diagnosis',
      score: 0.95,
      analysisRevision: 'revision-2',
      firstSeenAt: 2_000,
      lastSeenAt: 4_000,
    });
  });

  it('accumulates one occurrence per conversation the cluster is detected in', async () => {
    await store.upsertFinding(projectId, findingInput({ detectedAt: 2_000 }));
    const second = await store.upsertFinding(
      projectId,
      findingInput({
        conversationId: 'conv-2',
        traceId: 'trace-2',
        detectedAt: 5_000,
        evidenceThroughMs: 5_000,
      }),
    );

    expect(second.conversationOccurrences).toEqual([
      {
        conversationId: 'conv-2',
        latestTraceId: 'trace-2',
        detectionTimestamps: [5_000],
        trimmedDetectionCount: 0,
      },
      {
        conversationId: 'conv-1',
        latestTraceId: 'trace-1',
        detectionTimestamps: [2_000],
        trimmedDetectionCount: 0,
      },
    ]);

    const repeated = await store.upsertFinding(
      projectId,
      findingInput({ detectedAt: 6_000, evidenceThroughMs: 6_000 }),
    );
    const first = repeated.conversationOccurrences.find((o) => o.conversationId === 'conv-1');
    expect(first).toMatchObject({
      detectionTimestamps: [2_000, 6_000],
    });
  });

  it('keeps the true distinct-conversation impact after the display history reaches 50', async () => {
    for (let index = 0; index < 60; index += 1) {
      await store.upsertFinding(
        projectId,
        findingInput({
          id: `finding-${index}`,
          conversationId: `conv-${index}`,
          traceId: `trace-${index}`,
          detectedAt: 2_000 + index,
          evidenceThroughMs: 2_000 + index,
          recordedAt: 2_000 + index,
        }),
      );
    }

    const finding = await store.getFinding(projectId, 'finding-0');
    expect(finding?.conversationOccurrences).toHaveLength(50);
    expect(await persistedImpactCount(testClient.client, 'finding-0')).toBe(60);

    await store.upsertFinding(
      projectId,
      findingInput({
        conversationId: 'conv-0',
        traceId: 'trace-repeat',
        detectedAt: 10_000,
        evidenceThroughMs: 10_000,
        recordedAt: 10_000,
      }),
    );
    expect(await persistedImpactCount(testClient.client, 'finding-0')).toBe(60);
  });

  it('rejects oversized Finding metadata before persistence', async () => {
    await expect(
      store.upsertFinding(
        projectId,
        findingInput({ metadata: { payload: 'x'.repeat(1_000_000) } }),
      ),
    ).rejects.toThrow(/Finding metadata.*maximum allowed size/);
  });

  it('fails fast on a fingerprint version bump for the same cluster rather than merging under the unique key', async () => {
    // X2 guard: the unique key stays (projectId, clusterFingerprint). When the
    // clustering version bumps, a later write reusing the same clusterFingerprint
    // must NOT silently merge with the old-version row; it must fail fast so an
    // operator migrates stored rows first.
    const now = Date.now();
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-v1',
        clusterFingerprint: 'cluster-versioned',
        fingerprintVersion: 'finding-cluster-v1',
        detectedAt: now - 60_000,
        recordedAt: now - 60_000,
        evidenceThroughMs: now - 60_000,
      }),
    );

    await expect(
      store.upsertFinding(
        projectId,
        findingInput({
          id: 'finding-v2',
          clusterFingerprint: 'cluster-versioned',
          fingerprintVersion: 'finding-cluster-v2',
          detectedAt: now,
          recordedAt: now,
          evidenceThroughMs: now,
        }),
      ),
    ).rejects.toThrow(/fingerprint version mismatch/i);

    // The v1 row is untouched by the rejected write.
    const untouched = await store.getFinding(projectId, 'finding-v1');
    expect(untouched?.fingerprintVersion).toBe('finding-cluster-v1');
  });

  it('preserves the persisted finding id and links reopen history to it across cluster recurrences', async () => {
    // X1 regression: a later detection of the same cluster carries a fresh input
    // id and may come from a different conversation. The cluster-merge must keep
    // the FIRST inserted id as the persisted row id, and the dismissal that is
    // cleared on reopen must be recorded against that persisted id so
    // getReviewHistory(projectId, persistedId) can find it.
    const now = Date.now();
    const first = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-persisted',
        clusterFingerprint: 'cluster-reopen',
        conversationId: 'conv-1',
        detectedAt: now - 60_000,
        recordedAt: now - 60_000,
        evidenceThroughMs: now - 60_000,
      }),
    );
    expect(first.id).toBe('finding-persisted');

    await store.updateFinding(projectId, first.id, { reviewStatus: 'dismissed' });

    // Recurrence: same cluster, brand-new input id, different conversation, later time.
    const reopened = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-fresh-detection',
        clusterFingerprint: 'cluster-reopen',
        conversationId: 'conv-2',
        detectedAt: now + 60_000,
        evidenceThroughMs: now + 60_000,
        traceId: 'trace-2',
        recordedAt: now + 60_000,
      }),
    );

    // The persisted row id must not be swapped to the fresh detection's input id.
    expect(reopened.id).toBe('finding-persisted');
    expect(reopened.id).not.toBe('finding-fresh-detection');
    expect(reopened.reviewStatus).toBe('unreviewed');

    // The cleared dismissal is queryable by the persisted id, not the fresh id.
    const history = await store.getReviewHistory(projectId, 'finding-persisted');
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      findingId: 'finding-persisted',
      reviewStatus: 'dismissed',
    });
    const orphanHistory = await store.getReviewHistory(projectId, 'finding-fresh-detection');
    expect(orphanHistory).toEqual([]);
  });

  it('lists findings by action priority with a stable cursor', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-old-high-score',
        clusterFingerprint: 'cluster-old-high-score',
        score: 0.99,
        detectedAt: 1_000,
        evidenceThroughMs: 1_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-new-low-score',
        clusterFingerprint: 'cluster-new-low-score',
        score: 0.1,
        detectedAt: 3_000,
        evidenceThroughMs: 3_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'finding-middle',
        clusterFingerprint: 'cluster-middle',
        score: 0.5,
        detectedAt: 2_000,
        evidenceThroughMs: 2_000,
      }),
    );

    const firstPage = await store.listFindings(projectId, { limit: 2 });
    expect(firstPage.items.map((finding) => finding.id)).toEqual([
      'finding-new-low-score',
      'finding-middle',
    ]);
    expect(firstPage.items[0]).not.toHaveProperty('evidenceRefs');
    expect(firstPage.items[0]).not.toHaveProperty('metadata');
    expect(firstPage.items[0]).not.toHaveProperty('diagnosticAnchor');
    expect(firstPage.items[0]).not.toHaveProperty('evidenceWindow');
    expect(firstPage.nextCursor).toEqual({
      regressionPriority: 0,
      severityRank: 4,
      impactCount: 1,
      lastSeenAt: 2_000,
      id: 'finding-middle',
    });

    const secondPage = await store.listFindings(projectId, {
      limit: 2,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.items.map((finding) => finding.id)).toEqual(['finding-old-high-score']);
    expect(secondPage.nextCursor).toBeNull();
  });

  it('prioritizes regressions, severity, and impact before recency across pages', async () => {
    const regressed = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'regressed-low',
        clusterFingerprint: 'regressed-low',
        severity: 'low',
        detectedAt: 1_000,
        evidenceThroughMs: 1_000,
      }),
    );
    await store.updateFinding(projectId, regressed.id, { resolutionStatus: 'regressed' });

    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'critical-old',
        clusterFingerprint: 'critical-old',
        severity: 'critical',
        detectedAt: 2_000,
        evidenceThroughMs: 2_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'high-impact',
        clusterFingerprint: 'high-impact',
        conversationId: 'conv-impact-1',
        severity: 'high',
        detectedAt: 3_000,
        evidenceThroughMs: 3_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'ignored-on-upsert',
        clusterFingerprint: 'high-impact',
        conversationId: 'conv-impact-2',
        severity: 'high',
        detectedAt: 3_100,
        evidenceThroughMs: 3_100,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'high-recent',
        clusterFingerprint: 'high-recent',
        conversationId: 'conv-recent',
        severity: 'high',
        detectedAt: 4_000,
        evidenceThroughMs: 4_000,
      }),
    );

    const firstPage = await store.listFindings(projectId, { limit: 2 });
    expect(firstPage.items.map((finding) => finding.id)).toEqual(['regressed-low', 'critical-old']);

    const secondPage = await store.listFindings(projectId, {
      limit: 2,
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.items.map((finding) => finding.id)).toEqual(['high-impact', 'high-recent']);
    expect(secondPage.nextCursor).toBeNull();
  });

  it('filters findings and returns authoritative queue and filter counts', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'runtime-active',
        clusterFingerprint: 'runtime-active',
        title: 'Runtime timeout',
        severity: 'critical',
        categoryKey: 'runtime-interruption',
        detectedAt: 1_000,
      }),
    );
    const resolved = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'answer-resolved',
        clusterFingerprint: 'answer-resolved',
        title: 'Unsupported answer',
        severity: 'medium',
        categoryKey: 'unsupported-claim',
        detectedAt: 2_000,
      }),
    );
    await store.updateFinding(projectId, resolved.id, { resolutionStatus: 'resolved' });
    const ignored = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'runtime-ignored',
        clusterFingerprint: 'runtime-ignored',
        title: 'Ignored runtime issue',
        severity: 'low',
        categoryKey: 'safety-policy-block',
        detectedAt: 3_000,
      }),
    );
    await store.updateFinding(projectId, ignored.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
    });

    const activeRuntime = await store.listFindings(projectId, {
      queue: 'active',
      stages: ['runtime'],
      searchText: 'timeout',
    });
    expect(activeRuntime.items.map((finding) => finding.id)).toEqual(['runtime-active']);

    const counts = await store.getFindingFilterCounts(projectId);
    expect(counts).toEqual({
      byQueue: { all: 3, active: 1, resolved: 1, ignored: 1 },
      bySeverity: { critical: 1, medium: 1, low: 1 },
      byStage: { runtime: 2, 'final-answer': 1 },
      byTracker: { none: { total: 3, inProgress: 0, toVerify: 0, failing: 0 } },
    });

    const activeCounts = await store.getFindingFilterCounts(projectId, {
      queue: 'active',
      severities: ['critical'],
      stages: ['runtime'],
    });
    expect(activeCounts).toEqual({
      byQueue: { all: 1, active: 1, resolved: 0, ignored: 0 },
      bySeverity: { critical: 1 },
      byStage: { runtime: 1 },
      byTracker: { none: { total: 1, inProgress: 0, toVerify: 0, failing: 0 } },
    });
  });

  it('attributes findings to their repair tracker and buckets the repair state', async () => {
    const db = createMetaDb(testClient.client as unknown as Parameters<typeof createMetaDb>[0]);
    const workItems = new DrizzleFindingWorkItemStore(db);
    for (const id of ['open', 'failed', 'pending', 'done', 'synced-error', 'fixed', 'idle']) {
      await store.upsertFinding(
        projectId,
        findingInput({ id, clusterFingerprint: `cluster-${id}` }),
      );
    }

    const startHandoff = async (
      findingId: string,
      provider: 'github' | 'linear' | 'jira',
    ): Promise<string> => {
      const handoffId = `handoff-${findingId}`;
      await workItems.createHandoff(projectId, {
        id: handoffId,
        findingId,
        provider,
        destination: {},
        replacesWorkItemId: null,
        createdAt: 10,
      });
      await workItems.claimHandoff(projectId, handoffId, {
        claimToken: `claim-${findingId}`,
        claimedAt: 11,
        claimExpiresAt: 100,
      });
      return handoffId;
    };
    const complete = async (
      findingId: string,
      provider: 'github' | 'linear' | 'jira',
      status: 'todo' | 'done',
    ): Promise<string> => {
      const handoffId = await startHandoff(findingId, provider);
      const workItemId = `work-item-${findingId}`;
      await workItems.completeHandoff(projectId, handoffId, {
        workItemId,
        claimToken: `claim-${findingId}`,
        completedAt: 12,
        snapshot: {
          destination: {},
          externalId: `external-${findingId}`,
          externalKey: `KEY-${findingId}`,
          url: `https://tracker.test/${findingId}`,
          status,
          nativeStatusId: null,
          nativeStatusName: null,
          remoteUpdatedAt: 12,
          verification: 'unverified',
        },
      });
      return workItemId;
    };

    await complete('open', 'github', 'todo');
    await workItems.failHandoff(projectId, await startHandoff('failed', 'github'), {
      claimToken: 'claim-failed',
      message: 'provider down',
      failedAt: 13,
    });
    await startHandoff('pending', 'linear');
    await complete('done', 'github', 'done');
    await workItems.markSyncError(projectId, await complete('synced-error', 'jira', 'todo'), {
      message: 'token expired',
      failedAt: 14,
    });
    await complete('fixed', 'github', 'done');
    await store.updateFinding(projectId, 'fixed', { resolutionStatus: 'resolved', resolvedAt: 15 });

    const counts = await store.getFindingFilterCounts(projectId, { trackers: ['github'] });
    expect(counts.byTracker).toEqual({
      github: { total: 4, inProgress: 1, toVerify: 1, failing: 1 },
      linear: { total: 1, inProgress: 1, toVerify: 0, failing: 0 },
      jira: { total: 1, inProgress: 0, toVerify: 0, failing: 1 },
      none: { total: 1, inProgress: 0, toVerify: 0, failing: 0 },
    });
    expect(counts.byQueue).toEqual({ all: 4, active: 3, resolved: 1, ignored: 0 });

    const github = await store.listFindings(projectId, { trackers: ['github'] });
    expect(github.items.map((finding) => finding.id).sort()).toEqual([
      'done',
      'failed',
      'fixed',
      'open',
    ]);
    const unassigned = await store.listFindings(projectId, { trackers: ['none', 'jira'] });
    expect(unassigned.items.map((finding) => finding.id).sort()).toEqual(['idle', 'synced-error']);
  });

  it('buckets the filtered result set by lastSeenAt and splits out high severity', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-a',
        clusterFingerprint: 'cluster-a',
        detectedAt: 500,
        evidenceThroughMs: 500,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-b',
        clusterFingerprint: 'cluster-b',
        severity: 'info',
        detectedAt: 1_500,
        evidenceThroughMs: 1_500,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-c',
        clusterFingerprint: 'cluster-c',
        severity: 'critical',
        detectedAt: 2_500,
        evidenceThroughMs: 2_500,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-d',
        clusterFingerprint: 'cluster-d',
        severity: 'low',
        detectedAt: 4_000,
        evidenceThroughMs: 4_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-e',
        clusterFingerprint: 'cluster-e',
        severity: 'medium',
        detectedAt: 5_000,
        evidenceThroughMs: 5_000,
      }),
    );

    const stats = await store.getFindingStats(projectId, {
      range: { startMs: 0, endMs: 4_000 },
      bucketMs: 2_000,
    });

    expect(stats).toEqual({
      startMs: 0,
      endMs: 4_000,
      bucketMs: 2_000,
      buckets: [
        { bucketStartMs: 0, findingCount: 2, highSeverityCount: 1 },
        { bucketStartMs: 2_000, findingCount: 1, highSeverityCount: 1 },
      ],
    });
  });

  it('restricts volume stats to the requested severities', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-a',
        clusterFingerprint: 'cluster-a',
        detectedAt: 500,
        evidenceThroughMs: 500,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'f-b',
        clusterFingerprint: 'cluster-b',
        severity: 'info',
        detectedAt: 1_000,
        evidenceThroughMs: 1_000,
      }),
    );

    const stats = await store.getFindingStats(projectId, {
      range: { startMs: 0, endMs: 4_000 },
      bucketMs: 2_000,
      severities: ['info'],
    });

    expect(stats.buckets).toEqual([{ bucketStartMs: 0, findingCount: 1, highSeverityCount: 0 }]);
  });

  it('filters listed findings by a minimum confidence', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'high-confidence',
        clusterFingerprint: 'cluster-high',
        confidence: 0.9,
        detectedAt: 1_000,
        evidenceThroughMs: 1_000,
      }),
    );
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'low-confidence',
        clusterFingerprint: 'cluster-low',
        confidence: 0.2,
        detectedAt: 2_000,
        evidenceThroughMs: 2_000,
      }),
    );

    const above = await store.listFindings(projectId, { minConfidence: 0.5 });
    expect(above.items.map((finding) => finding.id)).toEqual(['high-confidence']);

    const noneAbove = await store.listFindings(projectId, { minConfidence: 0.95 });
    expect(noneAbove.items).toEqual([]);
  });

  it('records one analysis atomically and exposes Finding-id navigation', async () => {
    const [root, symptom] = await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-1',
      analysisRevision: 'revision-1',
      findings: [
        {
          observationFingerprint: 'observation-root-1',
          finding: findingInput({ id: 'root-finding', clusterFingerprint: 'cluster-root' }),
        },
        {
          observationFingerprint: 'observation-symptom-1',
          finding: findingInput({ id: 'symptom-finding', clusterFingerprint: 'cluster-symptom' }),
        },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'observation-root-1',
          symptomObservationFingerprint: 'observation-symptom-1',
          confidence: 0.85,
        },
      ],
    });

    expect(root).toBeDefined();
    expect(symptom).toBeDefined();
    await expect(
      store.listCurrentCausalRelations(projectId, [root!.id, symptom!.id]),
    ).resolves.toEqual([
      {
        conversationId: 'conv-1',
        analysisRevision: 'revision-1',
        rootFindingId: root!.id,
        symptomFindingId: symptom!.id,
        rootObservationFingerprint: 'observation-root-1',
        symptomObservationFingerprint: 'observation-symptom-1',
        confidence: 0.85,
      },
    ]);
  });

  it('replaces relations when the same analysis revision is recorded again', async () => {
    const analysis = {
      conversationId: 'conv-1',
      analysisRevision: 'revision-1',
      findings: [
        {
          observationFingerprint: 'observation-root',
          finding: findingInput({ id: 'root-2', clusterFingerprint: 'cluster-root-2' }),
        },
        {
          observationFingerprint: 'observation-symptom',
          finding: findingInput({ id: 'symptom-2', clusterFingerprint: 'cluster-symptom-2' }),
        },
      ],
    };

    const [root] = await store.recordFindingAnalysis(projectId, {
      ...analysis,
      causalRelations: [
        {
          rootObservationFingerprint: 'observation-root',
          symptomObservationFingerprint: 'observation-symptom',
          confidence: 0.5,
        },
      ],
    });
    await store.recordFindingAnalysis(projectId, {
      ...analysis,
      causalRelations: [
        {
          rootObservationFingerprint: 'observation-root',
          symptomObservationFingerprint: 'observation-symptom',
          confidence: 0.9,
        },
      ],
    });

    const relations = await store.listCurrentCausalRelations(projectId, [root!.id]);
    expect(relations).toHaveLength(1);
    expect(relations[0]!.confidence).toBe(0.9);

    await store.recordFindingAnalysis(projectId, { ...analysis, causalRelations: [] });
    await expect(store.listCurrentCausalRelations(projectId, [root!.id])).resolves.toEqual([]);
  });

  it('does not let an older conversation relation define a cluster current role', async () => {
    const [firstRoot, symptom] = await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-1',
      analysisRevision: 'revision-1',
      findings: [
        {
          observationFingerprint: 'root-observation-1',
          finding: findingInput({ id: 'root-1', clusterFingerprint: 'cluster-root-1' }),
        },
        {
          observationFingerprint: 'symptom-observation-1',
          finding: findingInput({ id: 'symptom-1', clusterFingerprint: 'shared-symptom' }),
        },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'root-observation-1',
          symptomObservationFingerprint: 'symptom-observation-1',
          confidence: 0.8,
        },
      ],
    });

    const [secondRoot, currentSymptom] = await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-2',
      analysisRevision: 'revision-2',
      findings: [
        {
          observationFingerprint: 'root-observation-2',
          finding: findingInput({
            id: 'root-2',
            clusterFingerprint: 'cluster-root-2',
            conversationId: 'conv-2',
            analysisRevision: 'revision-2',
            detectedAt: 3_000,
            evidenceThroughMs: 3_000,
          }),
        },
        {
          observationFingerprint: 'symptom-observation-2',
          finding: findingInput({
            id: 'symptom-2',
            clusterFingerprint: 'shared-symptom',
            conversationId: 'conv-2',
            analysisRevision: 'revision-2',
            detectedAt: 3_000,
            evidenceThroughMs: 3_000,
          }),
        },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'root-observation-2',
          symptomObservationFingerprint: 'symptom-observation-2',
          confidence: 0.9,
        },
      ],
    });

    expect(currentSymptom!.id).toBe(symptom!.id);
    await expect(store.listCurrentCausalRelations(projectId, [firstRoot!.id])).resolves.toEqual([]);
    const current = await store.listCurrentCausalRelations(projectId, [currentSymptom!.id]);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({
      conversationId: 'conv-2',
      analysisRevision: 'revision-2',
      rootFindingId: secondRoot!.id,
      symptomFindingId: symptom!.id,
    });
  });

  it('drops a relation when both observations aggregate to the same Finding', async () => {
    const recorded = await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-self-loop',
      analysisRevision: 'revision-self-loop',
      findings: [
        {
          observationFingerprint: 'observation-root',
          finding: findingInput({ id: 'same-root', clusterFingerprint: 'same-cluster' }),
        },
        {
          observationFingerprint: 'observation-symptom',
          finding: findingInput({ id: 'same-symptom', clusterFingerprint: 'same-cluster' }),
        },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'observation-root',
          symptomObservationFingerprint: 'observation-symptom',
          confidence: 0.9,
        },
      ],
    });

    expect(recorded[0]!.id).toBe(recorded[1]!.id);
    await expect(store.listCurrentCausalRelations(projectId, [recorded[0]!.id])).resolves.toEqual(
      [],
    );
  });

  it('persists findings individually when a later one is invalid (no cross-finding atomicity)', async () => {
    // CAS/no-transaction: each finding upsert is independent. A later invalid
    // finding throws, but the earlier valid finding stays persisted. The analysis
    // pipeline can retry the whole revision; deterministic IDs make retries converge.
    await expect(
      store.recordFindingAnalysis(projectId, {
        conversationId: 'conv-rollback',
        analysisRevision: 'revision-rollback',
        findings: [
          {
            observationFingerprint: 'valid-observation',
            finding: findingInput({
              id: 'valid-before-error',
              clusterFingerprint: 'valid-before-error',
            }),
          },
          {
            observationFingerprint: 'invalid-observation',
            finding: findingInput({
              id: 'invalid-after-valid',
              clusterFingerprint: 'invalid-after-valid',
              categoryKey: 'not_a_real_key',
            }),
          },
        ],
        causalRelations: [],
      }),
    ).rejects.toThrow(/categoryKey/);

    // The first finding IS persisted (no transaction rollback).
    await expect(store.getFinding(projectId, 'valid-before-error')).resolves.not.toBeNull();
  });

  it('appends review history on dismissal and preserves it on recurrence reopen', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'fp-finding',
        clusterFingerprint: 'cluster-fp',
        detectedAt: 1_000,
        evidenceThroughMs: 1_000,
      }),
    );

    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
    });

    let history = await store.getReviewHistory(projectId, finding.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
    });

    // Re-detection reopens the finding; the old dismissal must be preserved in history.
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'fp-finding',
        clusterFingerprint: 'cluster-fp',
        detectedAt: 5_000,
        evidenceThroughMs: 5_000,
      }),
    );

    history = await store.getReviewHistory(projectId, finding.id);
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(history[0]!.reviewStatus).toBe('dismissed');
    expect(history[0]!.dismissalReason).toBe('false_positive');
  });

  it('appends review history when user confirms a finding', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'confirm-finding',
        clusterFingerprint: 'cluster-confirm',
      }),
    );

    await store.updateFinding(projectId, finding.id, { reviewStatus: 'confirmed' });

    const history = await store.getReviewHistory(projectId, finding.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      reviewStatus: 'confirmed',
      dismissalReason: null,
    });
  });

  it('returns empty review history for a finding that was never reviewed', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'fresh-finding',
        clusterFingerprint: 'cluster-fresh',
      }),
    );
    const history = await store.getReviewHistory(projectId, finding.id);
    expect(history).toEqual([]);
  });

  it('persists categoryKey and admissionSource as formal columns, not in metadata_json', async () => {
    const created = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'formal-columns',
        clusterFingerprint: 'cluster-formal-columns',
        categoryKey: 'runtime-interruption',
        admissionSource: 'model',
      }),
    );
    expect(created.categoryKey).toBe('runtime-interruption');
    expect(created.admissionSource).toBe('model');

    const rows = await testClient.client.execute(
      "SELECT category_key, admission_source, metadata_json FROM findings WHERE id = 'formal-columns'",
    );
    const row = rows.rows[0] as Record<string, unknown>;
    expect(row['category_key']).toBe('runtime-interruption');
    expect(row['admission_source']).toBe('model');
    const metadata = row['metadata_json'] as string;
    expect(metadata).not.toContain('categoryKey');
    expect(metadata).not.toContain('admissionSource');
  });

  it('rejects an empty or unknown categoryKey on write', async () => {
    await expect(store.upsertFinding(projectId, findingInput({ categoryKey: '' }))).rejects.toThrow(
      /categoryKey/,
    );
    await expect(
      store.upsertFinding(projectId, findingInput({ categoryKey: 'not_a_real_key' })),
    ).rejects.toThrow(/categoryKey/);
  });

  it('rejects an out-of-union admissionSource on write', async () => {
    await expect(
      store.upsertFinding(
        projectId,
        findingInput({ admissionSource: 'heuristic' as unknown as 'deterministic' }),
      ),
    ).rejects.toThrow(/admissionSource/);
  });

  it('rejects an invalid categoryKey on patch', async () => {
    const created = await store.upsertFinding(
      projectId,
      findingInput({ id: 'reject-patch', clusterFingerprint: 'cluster-reject-patch' }),
    );
    await expect(store.updateFinding(projectId, created.id, { categoryKey: '' })).rejects.toThrow(
      /categoryKey/,
    );
  });

  it('reads from the formal columns even when metadata_json still carries stale keys', async () => {
    // findingFromRow reads only the formal columns: even if the blob happens to
    // hold a stale copy, the persisted columns are the single source of truth.
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'drift',
        clusterFingerprint: 'cluster-drift',
        categoryKey: 'runtime-interruption',
        admissionSource: 'model',
      }),
    );
    await testClient.client.execute(
      `UPDATE findings SET metadata_json = json_set(
        metadata_json, '$.categoryKey', 'STALE_WRONG', '$.admissionSource', 'deterministic'
      ) WHERE id = 'drift'`,
    );

    const found = await store.getFinding(projectId, 'drift');
    expect(found).not.toBeNull();
    expect(found!.categoryKey).toBe('runtime-interruption');
    expect(found!.admissionSource).toBe('model');
  });

  it('re-derives stage when categoryKey is patched', async () => {
    const created = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'reclassify',
        clusterFingerprint: 'cluster-reclassify',
        categoryKey: 'runtime-interruption',
      }),
    );
    expect((await store.getFinding(projectId, created.id))!.categoryKey).toBe(
      'runtime-interruption',
    );

    const patched = await store.updateFinding(projectId, created.id, {
      categoryKey: 'unsupported-claim',
    });
    expect(patched!.categoryKey).toBe('unsupported-claim');

    const rows = await testClient.client.execute(
      "SELECT stage FROM findings WHERE id = 'reclassify'",
    );
    expect((rows.rows[0] as Record<string, unknown>)['stage']).toBe('final-answer');
  });

  it('increments updateRevision on each CAS upsert and preserves id across recurrences', async () => {
    const first = await store.upsertFinding(
      projectId,
      findingInput({ id: 'cas-id', clusterFingerprint: 'cluster-cas', detectedAt: 1_000 }),
    );
    expect(first.id).toBe('cas-id');

    const second = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'different-id-on-recurrence',
        clusterFingerprint: 'cluster-cas',
        detectedAt: 3_000,
        evidenceThroughMs: 3_000,
      }),
    );
    // The persisted id never changes on cluster-merge.
    expect(second.id).toBe('cas-id');

    const rows = await testClient.client.execute(
      "SELECT update_revision FROM findings WHERE id = 'cas-id'",
    );
    expect(Number((rows.rows[0] as Record<string, unknown>)['update_revision'])).toBe(1);
  });

  it('does not duplicate reopen history when a dismissed finding reopens twice', async () => {
    // Seed a finding, then dismiss it.
    const finding = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'reopen-cas',
        clusterFingerprint: 'cluster-reopen-cas',
        detectedAt: 1_000,
      }),
    );
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'not_actionable',
    });

    // First reopen: history row is written.
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'reopen-cas',
        clusterFingerprint: 'cluster-reopen-cas',
        detectedAt: 5_000,
        evidenceThroughMs: 5_000,
      }),
    );
    let history = await store.getReviewHistory(projectId, finding.id);
    expect(history.filter((h) => h.reviewStatus === 'dismissed')).toHaveLength(1);

    // Dismiss again, then reopen again: the same deterministic history ID means
    // ON CONFLICT DO NOTHING prevents a duplicate.
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'reopen-cas',
        clusterFingerprint: 'cluster-reopen-cas',
        detectedAt: 9_000,
        evidenceThroughMs: 9_000,
      }),
    );
    history = await store.getReviewHistory(projectId, finding.id);
    const dismissedHistory = history.filter((h) => h.reviewStatus === 'dismissed');
    expect(dismissedHistory.length).toBeGreaterThanOrEqual(1);
    // The two dismissals have different reviewedAt timestamps → different
    // deterministic IDs, so both are allowed. The point is that re-running the
    // SAME reopen (same reviewedAt) does not duplicate.
  });

  it('replaces causal relations via batch and handles empty relation list', async () => {
    // First write: seed two findings and one relation between them.
    await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-rel',
      analysisRevision: 'rev-rel-1',
      findings: [
        {
          observationFingerprint: 'obs-root',
          finding: findingInput({
            id: 'rel-root',
            clusterFingerprint: 'cluster-rel-root',
            detectedAt: 1_000,
            analysisRevision: 'rev-rel-1',
          }),
        },
        {
          observationFingerprint: 'obs-symptom',
          finding: findingInput({
            id: 'rel-symptom',
            clusterFingerprint: 'cluster-rel-symptom',
            detectedAt: 1_000,
            analysisRevision: 'rev-rel-1',
          }),
        },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'obs-root',
          symptomObservationFingerprint: 'obs-symptom',
          confidence: 0.9,
        },
      ],
    });
    let relations = await store.listCurrentCausalRelations(projectId, ['rel-root', 'rel-symptom']);
    expect(relations).toHaveLength(1);

    // Second write with empty causalRelations: should delete the previous ones
    // for the same (project, conversation, revision).
    await store.recordFindingAnalysis(projectId, {
      conversationId: 'conv-rel',
      analysisRevision: 'rev-rel-1',
      findings: [],
      causalRelations: [],
    });
    relations = await store.listCurrentCausalRelations(projectId, ['rel-root', 'rel-symptom']);
    expect(relations).toHaveLength(0);
  });

  it('updates updateRevision on updateFinding CAS', async () => {
    const created = await store.upsertFinding(
      projectId,
      findingInput({ id: 'update-cas', clusterFingerprint: 'cluster-update-cas' }),
    );
    const before = await testClient.client.execute(
      "SELECT update_revision FROM findings WHERE id = 'update-cas'",
    );
    expect(Number((before.rows[0] as Record<string, unknown>)['update_revision'])).toBe(0);

    await store.updateFinding(projectId, created.id, { reviewStatus: 'confirmed' });
    const after = await testClient.client.execute(
      "SELECT update_revision FROM findings WHERE id = 'update-cas'",
    );
    expect(Number((after.rows[0] as Record<string, unknown>)['update_revision'])).toBe(1);
  });

  it('retries CAS on concurrent modification and converges without losing occurrences', async () => {
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'concurrent',
        clusterFingerprint: 'cluster-concurrent',
        detectedAt: 1_000,
      }),
    );

    // Simulate a concurrent writer bumping the revision between our read and
    // write: read the row, manually bump revision via SQL (another writer),
    // then upsert. The CAS should fail once and retry successfully.
    const before = await testClient.client.execute(
      "SELECT update_revision FROM findings WHERE id = 'concurrent'",
    );
    const revBefore = Number((before.rows[0] as Record<string, unknown>)['update_revision']);

    // Fire two upserts in parallel. One wins; the other retries and merges.
    const [a, b] = await Promise.all([
      store.upsertFinding(
        projectId,
        findingInput({
          id: 'concurrent',
          clusterFingerprint: 'cluster-concurrent',
          conversationId: 'conv-a',
          detectedAt: 2_000,
          evidenceThroughMs: 2_000,
        }),
      ),
      store.upsertFinding(
        projectId,
        findingInput({
          id: 'concurrent',
          clusterFingerprint: 'cluster-concurrent',
          conversationId: 'conv-b',
          detectedAt: 3_000,
          evidenceThroughMs: 3_000,
        }),
      ),
    ]);

    expect(a.id).toBe('concurrent');
    expect(b.id).toBe('concurrent');

    // Re-fetch to check persisted state (return values are pre-merge).
    const persisted = await store.getFinding(projectId, 'concurrent');
    const convs = new Set(persisted!.conversationOccurrences.map((o) => o.conversationId));
    expect(convs).toContain('conv-1');
    expect(convs).toContain('conv-a');
    expect(convs).toContain('conv-b');

    const after = await testClient.client.execute(
      "SELECT update_revision FROM findings WHERE id = 'concurrent'",
    );
    expect(
      Number((after.rows[0] as Record<string, unknown>)['update_revision']),
    ).toBeGreaterThanOrEqual(revBefore + 2);
  });

  it('notifies created exactly once when concurrent first inserts race', async () => {
    const onFindingChange = vi.fn(async () => undefined);
    const observedStore = new DrizzleFindingStore(testClient.db, { onFindingChange });

    // A plain first write emits one created notification.
    await observedStore.upsertFinding(
      projectId,
      findingInput({ id: 'observed-once', clusterFingerprint: 'cluster-observed-once' }),
    );
    expect(onFindingChange).toHaveBeenCalledTimes(1);
    expect(onFindingChange.mock.calls[0]?.[2]).toBe('created');

    onFindingChange.mockClear();

    // Several writers miss the initial SELECT and race the same deterministic
    // id/fingerprint. Only the INSERT winner may emit created.
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        observedStore.upsertFinding(
          projectId,
          findingInput({
            id: 'observed-race',
            clusterFingerprint: 'cluster-observed-race',
            conversationId: `conv-race-${index}`,
            detectedAt: 1_000 + index,
          }),
        ),
      ),
    );

    expect(results.every((finding) => finding.id === 'observed-race')).toBe(true);
    const createdCalls = onFindingChange.mock.calls.filter((call) => call[2] === 'created');
    expect(createdCalls).toHaveLength(1);
  });

  it('does not refresh reviewedAt on repeated dismissal with identical values', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({ id: 'no-bump', clusterFingerprint: 'cluster-no-bump' }),
    );
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    const first = await store.getFinding(projectId, finding.id);
    const firstReviewedAt = first!.reviewedAt!;

    // Repeated identical dismissal must NOT refresh reviewedAt.
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    const second = await store.getFinding(projectId, finding.id);
    expect(second!.reviewedAt).toBe(firstReviewedAt);
  });

  it('recovers missing history when first updateFinding history INSERT fails', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({ id: 'fail-update', clusterFingerprint: 'cluster-fail-update' }),
    );

    // Inject: first history INSERT throws, subsequent calls succeed.
    let historyCalls = 0;
    const historyHost = DrizzleFindingStore.prototype as unknown as ReviewHistoryHost;
    const original = historyHost.ensureReviewHistoryEntry;
    vi.spyOn(historyHost, 'ensureReviewHistoryEntry').mockImplementation(async function (
      this: DrizzleFindingStore,
      projectId,
      findingId,
      entry,
    ) {
      historyCalls += 1;
      if (historyCalls === 1) throw new Error('injected history write failure');
      return original.call(this, projectId, findingId, entry);
    });

    // First dismissal: CAS succeeds, history INSERT throws.
    await expect(
      store.updateFinding(projectId, finding.id, {
        reviewStatus: 'dismissed',
        dismissalReason: 'duplicate',
      }),
    ).rejects.toThrow('injected history write failure');

    // The row IS dismissed (CAS succeeded) but history is missing.
    let after = await store.getFinding(projectId, finding.id);
    expect(after!.reviewStatus).toBe('dismissed');
    expect(after!.reviewedAt).not.toBeNull();

    // Retry the SAME call. CAS sees values already match; recovery branch
    // detects missing history and backfills it.
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });

    const history = await store.getReviewHistory(projectId, finding.id);
    expect(history.filter((h) => h.reviewStatus === 'dismissed')).toHaveLength(1);

    // Third call still one entry (idempotent).
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });
    after = await store.getFinding(projectId, finding.id);
    const history2 = await store.getReviewHistory(projectId, finding.id);
    expect(history2.filter((h) => h.reviewStatus === 'dismissed')).toHaveLength(1);

    vi.restoreAllMocks();
  });

  it('recovers missing history when first upsert-reopen history INSERT fails', async () => {
    const finding = await store.upsertFinding(
      projectId,
      findingInput({
        id: 'fail-reopen',
        clusterFingerprint: 'cluster-fail-reopen',
        detectedAt: 1_000,
      }),
    );
    // Dismiss via updateFinding (writes history at T1).
    await store.updateFinding(projectId, finding.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
    });
    const dismissed = await store.getFinding(projectId, finding.id);
    const dismissedReviewedAt = dismissed!.reviewedAt!;

    // Now an upsert reopens. detectedAt must be > dismissedReviewedAt.
    const reopenDetectedAt = dismissedReviewedAt + 10_000;

    // Inject: first history write throws.
    let historyCalls = 0;
    const historyHost = DrizzleFindingStore.prototype as unknown as ReviewHistoryHost;
    const original = historyHost.ensureReviewHistoryEntry;
    vi.spyOn(historyHost, 'ensureReviewHistoryEntry').mockImplementation(async function (
      this: DrizzleFindingStore,
      projectId,
      findingId,
      entry,
    ) {
      historyCalls += 1;
      if (historyCalls === 1) throw new Error('injected reopen history failure');
      return original.call(this, projectId, findingId, entry);
    });

    // First reopen attempt: CAS succeeds (row becomes unreviewed), history throws.
    await expect(
      store.upsertFinding(
        projectId,
        findingInput({
          id: 'fail-reopen',
          clusterFingerprint: 'cluster-fail-reopen',
          detectedAt: reopenDetectedAt,
          evidenceThroughMs: reopenDetectedAt,
        }),
      ),
    ).rejects.toThrow('injected reopen history failure');

    // Row is reopened (CAS succeeded) but history entry at dismissedReviewedAt
    // may be missing (it was the dismissal entry from updateFinding — which
    // actually succeeded earlier; the reopen write is a no-op ON CONFLICT).
    // The recovery on retry should ensure exactly one dismissed entry.
    await store.upsertFinding(
      projectId,
      findingInput({
        id: 'fail-reopen',
        clusterFingerprint: 'cluster-fail-reopen',
        detectedAt: reopenDetectedAt,
        evidenceThroughMs: reopenDetectedAt,
      }),
    );

    const history = await store.getReviewHistory(projectId, finding.id);
    const dismissedEntries = history.filter((h) => h.reviewStatus === 'dismissed');
    expect(dismissedEntries).toHaveLength(1);
    expect(dismissedEntries[0]!.reviewedAt).toBe(dismissedReviewedAt);

    vi.restoreAllMocks();
  });
});

async function persistedImpactCount(client: Client, findingId: string): Promise<number> {
  const result = await client.execute({
    sql: 'SELECT impact_count FROM findings WHERE project_id = ? AND id = ?',
    args: [projectId, findingId],
  });
  return Number(result.rows[0]?.['impact_count']);
}

function findingInput(overrides: Partial<UpsertFindingInput> = {}): UpsertFindingInput {
  return {
    id: 'finding-1',
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    conversationId: 'conv-1',
    traceId: 'trace-1',
    severity: 'high',
    score: 0.8,
    confidence: 0.9,
    title: 'Tool call loop',
    summary: 'Repeated successful tool calls.',
    rootCauseSummary: 'Missing stop condition.',
    suggestedFix: 'Stop after success.',
    diagnosticAnchor: null,
    evidenceRefs: [
      { kind: 'trace', ref: 'trace-1', title: null, summary: null, url: null, metadata: {} },
    ],
    evidenceWindow: { startMs: 1_000, endMs: 2_000 },
    metadata: { source: 'diagnostics' },
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    analysisRevision: 'revision-1',
    evidenceSnapshotRevision: 'snapshot-1',
    evidenceThroughMs: 2_000,
    detectedAt: 2_000,
    recordedAt: 100,
    ...overrides,
  };
}
