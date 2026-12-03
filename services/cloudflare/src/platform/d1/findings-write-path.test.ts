import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DrizzleFindingStore } from '@provon/meta-store/findings/finding-store';
import type {
  FindingStore,
  RecordFindingAnalysisInput,
  UpsertFindingInput,
} from '@provon/diagnostics/findings/store';
import { createMetaStoreApiAssemblyAdapters } from '@provon/api/deployments/meta-store-adapters';
import { createWorkerMetaDb } from './meta-db.js';

/**
 * Findings write-path regression suite on REAL workerd + D1 (binding PROVON_META_DB).
 *
 * Why this file exists:
 *   drizzle-orm@0.36.4's D1 session implements db.transaction() by issuing raw
 *   `BEGIN`/`COMMIT` SQL, which workerd's D1 runtime rejects:
 *     "D1_ERROR: To execute a transaction, please use the state.storage.transaction()
 *      ... APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements."
 *   The production DrizzleFindingStore's command methods (upsertFinding,
 *   recordFindingAnalysis, updateFinding) previously wrapped every write in
 *   db.transaction, so they failed on D1. This suite drives the store's PUBLIC
 *   interface (no hand-rolled store, no fake Drizzle transaction) against the real
 *   D1 binding and pins the corrected batch-based atomicity contract.
 *
 * Fixture discipline:
 *   - Every test mints its own org/project/cluster via random ids; tests never share rows.
 *   - Findings rows are written ONLY through the store under test. Raw D1 inserts below
 *     are limited to fixture scaffolding (organizations/projects) and the explicit
 *     D1-batch driver-capability probe in section E.
 */

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function uniq(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

/** Minimal valid UpsertFindingInput, modeled on packages/meta-store finding-store.test.ts. */
function findingInput(overrides: Partial<UpsertFindingInput> = {}): UpsertFindingInput {
  const cluster = overrides.clusterFingerprint ?? uniq('cluster');
  return {
    id: uniq('finding'),
    clusterFingerprint: cluster,
    fingerprintVersion: 'finding-cluster-v1',
    conversationId: uniq('conv'),
    traceId: uniq('trace'),
    severity: 'high',
    score: 0.8,
    confidence: 0.9,
    title: 'Tool call loop',
    summary: 'Repeated successful tool calls.',
    rootCauseSummary: 'Missing stop condition.',
    suggestedFix: 'Stop after success.',
    diagnosticAnchor: null,
    evidenceRefs: [
      { kind: 'trace', ref: uniq('eref'), title: null, summary: null, url: null, metadata: {} },
    ],
    evidenceWindow: { startMs: NOW - MIN, endMs: NOW },
    metadata: { source: 'diagnostics' },
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    analysisRevision: uniq('revision'),
    evidenceSnapshotRevision: uniq('snap'),
    evidenceThroughMs: NOW,
    detectedAt: NOW,
    recordedAt: NOW,
    ...overrides,
  };
}

async function seedProject(): Promise<string> {
  const client = env.PROVON_META_DB;
  const orgId = uniq('org');
  const projectId = uniq('proj');
  const now = Date.now();
  await client
    .prepare(
      `INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
       VALUES (?, ?, ?, 'standard', ?, ?)`,
    )
    .bind(orgId, uniq('slug'), 'Findings Write Path Test', now, now)
    .run();
  await client
    .prepare(
      `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
       VALUES (?, ?, ?, 'Findings Write Path Test', ?, ?)`,
    )
    .bind(projectId, orgId, uniq('pslug'), now, now)
    .run();
  return projectId;
}

function directStore(): DrizzleFindingStore {
  return new DrizzleFindingStore(createWorkerMetaDb(env));
}

/**
 * F) Production-wiring path: the exact adapter factory the worker uses.
 *
 * services/cloudflare/src/platform/runtime-adapters.ts ->
 *   createWorkerRuntimeAdapters() -> createMetaStoreApiAssemblyAdapters(), and
 *   createAnalysisStores() is where production does `new DrizzleFindingStore(metaDb)`.
 * We invoke that factory directly (the worker wrapper only adds PROVON_AUTH_SECRET resolution
 * and observability wiring that createAnalysisStores does not touch).
 */
function productionFindingStore(): FindingStore {
  const adapters = createMetaStoreApiAssemblyAdapters({
    credentialSecretKey: 'worker-findings-write-path-test-secret-key',
    // createAnalysisStores never calls this; stub it out.
    createObservabilityServices: () => {
      throw new Error('createObservabilityServices must not be invoked by analysis stores');
    },
  });
  const stores = adapters.createAnalysisStores({ metaDb: createWorkerMetaDb(env) });
  if (!stores.findingStore) throw new Error('production factory did not provide findingStore');
  return stores.findingStore;
}

describe('A) upsertFinding / recordFindingAnalysis succeed on real workerd+D1', () => {
  it('upserts a finding and reads it back through the store', async () => {
    const projectId = await seedProject();
    const store = directStore();
    const input = findingInput();

    const created = await store.upsertFinding(projectId, input);
    expect(created.id).toBe(input.id);
    expect(created.clusterFingerprint).toBe(input.clusterFingerprint);
    expect(created.reviewStatus).toBe('unreviewed');
    expect(created.resolutionStatus).toBe('unresolved');

    const read = await store.getFinding(projectId, created.id);
    expect(read).not.toBeNull();
    expect(read?.title).toBe(input.title);
    // impactCount is a persisted ranking column derived from occurrences.length;
    // the public Finding aggregate exposes it via conversationOccurrences.
    expect(read?.conversationOccurrences).toHaveLength(1);
    expect(read?.conversationOccurrences[0]?.conversationId).toBe(input.conversationId);
  });

  it('recordFindingAnalysis persists findings and their causal edge; a same-analysis retry is idempotent', async () => {
    const projectId = await seedProject();
    const store = directStore();
    const analysisRevision = uniq('rev');
    const conversationId = uniq('conv');

    const root = findingInput({
      conversationId,
      analysisRevision,
      clusterFingerprint: uniq('cluster-root'),
    });
    const symptom = findingInput({
      conversationId,
      analysisRevision,
      clusterFingerprint: uniq('cluster-symptom'),
    });
    const input: RecordFindingAnalysisInput = {
      conversationId,
      analysisRevision,
      findings: [
        { observationFingerprint: 'obs-root', finding: root },
        { observationFingerprint: 'obs-symptom', finding: symptom },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'obs-root',
          symptomObservationFingerprint: 'obs-symptom',
          confidence: 0.9,
        },
      ],
    };

    const [firstRoot, firstSymptom] = await store.recordFindingAnalysis(projectId, input);
    if (!firstRoot || !firstSymptom) {
      throw new Error('recordFindingAnalysis returned fewer than the two seeded findings');
    }
    expect(firstRoot.clusterFingerprint).toBe(root.clusterFingerprint);
    expect(firstSymptom.clusterFingerprint).toBe(symptom.clusterFingerprint);

    let relations = await store.listCurrentCausalRelations(projectId, [
      firstRoot.id,
      firstSymptom.id,
    ]);
    expect(relations).toHaveLength(1);
    expect(relations[0]?.rootFindingId).toBe(firstRoot.id);
    expect(relations[0]?.symptomFindingId).toBe(firstSymptom.id);

    // Retry the SAME analysis atomically: same revision/conversation must not duplicate
    // findings (cluster merge) and must leave exactly one edge.
    await store.recordFindingAnalysis(projectId, input);
    relations = await store.listCurrentCausalRelations(projectId, [firstRoot.id, firstSymptom.id]);
    expect(relations).toHaveLength(1);

    const rootAfter = await store.getFinding(projectId, firstRoot.id);
    expect(rootAfter?.conversationOccurrences).toHaveLength(1);
  });
});

describe('B) concurrent writes to one cluster keep both conversations/detections', () => {
  it('Promise.all over two conversations merges both occurrences with correct impactCount', async () => {
    const projectId = await seedProject();
    const store = directStore();
    const cluster = uniq('cluster-race');
    const t0 = NOW - 2 * MIN;
    const t1 = NOW - MIN;

    const conversationA = uniq('conv-a');
    const conversationB = uniq('conv-b');
    const [a, b] = await Promise.all([
      store.upsertFinding(
        projectId,
        findingInput({
          clusterFingerprint: cluster,
          conversationId: conversationA,
          traceId: uniq('trace-a'),
          detectedAt: t0,
          evidenceThroughMs: t0,
          recordedAt: t0,
        }),
      ),
      store.upsertFinding(
        projectId,
        findingInput({
          clusterFingerprint: cluster,
          conversationId: conversationB,
          traceId: uniq('trace-b'),
          detectedAt: t1,
          evidenceThroughMs: t1,
          recordedAt: t1,
        }),
      ),
    ]);

    // Same persisted id across the two concurrent writers.
    expect(a.id).toBe(b.id);

    const stored = await store.getFinding(projectId, a.id);
    expect(stored).not.toBeNull();
    expect(stored?.conversationOccurrences).toHaveLength(2);
    const byConv = new Map(
      (stored?.conversationOccurrences ?? []).map((o) => [o.conversationId, o]),
    );
    const convA = byConv.get(conversationA);
    const convB = byConv.get(conversationB);
    expect(convA?.detectionTimestamps).toEqual([t0]);
    expect(convB?.detectionTimestamps).toEqual([t1]);
  });
});

describe('C) older detection does not overwrite newer diagnosis content', () => {
  it('keeps the newer title/score and the first-inserted persisted id', async () => {
    const projectId = await seedProject();
    const store = directStore();
    const cluster = uniq('cluster-version');

    const newer = await store.upsertFinding(
      projectId,
      findingInput({
        clusterFingerprint: cluster,
        title: 'Newer diagnosis',
        score: 0.95,
        detectedAt: NOW,
        evidenceThroughMs: NOW,
        recordedAt: NOW,
      }),
    );

    // Older detection (earlier detectedAt) of the SAME cluster.
    const older = await store.upsertFinding(
      projectId,
      findingInput({
        clusterFingerprint: cluster,
        id: uniq('finding-late'), // fresh id must NOT replace the persisted one
        title: 'Older diagnosis',
        score: 0.1,
        detectedAt: NOW - 10 * MIN,
        evidenceThroughMs: NOW - 10 * MIN,
        recordedAt: NOW - 10 * MIN,
      }),
    );

    expect(older.id).toBe(newer.id); // persisted id stable
    const stored = await store.getFinding(projectId, newer.id);
    expect(stored?.title).toBe('Newer diagnosis'); // newer content wins
    expect(stored?.score).toBe(0.95);
    expect(stored?.firstSeenAt).toBe(NOW - 10 * MIN);
    expect(stored?.lastSeenAt).toBe(NOW);
  });
});

describe('D) dismissed finding reopening records review history exactly once', () => {
  it('writes one dismissed-history row when a later detection reopens a dismissed finding', async () => {
    const projectId = await seedProject();
    const store = directStore();

    const created = await store.upsertFinding(projectId, findingInput());
    await store.updateFinding(projectId, created.id, {
      reviewStatus: 'dismissed',
      dismissalReason: 'other',
    });

    // A later detection reopens the dismissed cluster.
    await store.upsertFinding(
      projectId,
      findingInput({
        clusterFingerprint: created.clusterFingerprint,
        detectedAt: NOW + MIN,
        evidenceThroughMs: NOW + MIN,
        recordedAt: NOW + MIN,
      }),
    );

    const history = await store.getReviewHistory(projectId, created.id);
    expect(history).toHaveLength(1);
    expect(history[0]?.reviewStatus).toBe('dismissed');
    expect(history[0]?.dismissalReason).toBe('other');

    const reopened = await store.getFinding(projectId, created.id);
    expect(reopened?.reviewStatus).toBe('unreviewed');
    expect(reopened?.dismissalReason).toBeNull();

    // NOTE (D sub): injecting a partial failure after the finding reopen but before
    // the review-history insert to exercise "history write failure -> retry backfills"
    // is not reliably injectable inside D1's atomic batch primitive from a worker test.
    // That failure-mode coverage lives on the libSQL side with a controllable wrapper;
    // this suite pins the happy-path invariant (exactly one history row per dismissal).
  });
});

describe('E) causal-relation replacement and D1 batch atomicity', () => {
  it('writes a causal edge, then clears it when the same revision re-runs with no relations', async () => {
    const projectId = await seedProject();
    const store = directStore();
    const analysisRevision = uniq('rev');
    const conversationId = uniq('conv');

    const root = findingInput({ conversationId, analysisRevision, clusterFingerprint: uniq('cr') });
    const symptom = findingInput({
      conversationId,
      analysisRevision,
      clusterFingerprint: uniq('cs'),
    });
    const [rootRow, symptomRow] = await store.recordFindingAnalysis(projectId, {
      conversationId,
      analysisRevision,
      findings: [
        { observationFingerprint: 'obs-root', finding: root },
        { observationFingerprint: 'obs-symptom', finding: symptom },
      ],
      causalRelations: [
        {
          rootObservationFingerprint: 'obs-root',
          symptomObservationFingerprint: 'obs-symptom',
          confidence: 0.9,
        },
      ],
    });
    if (!rootRow || !symptomRow) {
      throw new Error('recordFindingAnalysis returned fewer than the two seeded findings');
    }

    // Pre-state: the edge really exists after the first analysis.
    let edges = await store.listCurrentCausalRelations(projectId, [rootRow.id, symptomRow.id]);
    expect(edges).toHaveLength(1);
    expect(edges[0]?.rootFindingId).toBe(rootRow.id);
    expect(edges[0]?.symptomFindingId).toBe(symptomRow.id);

    // Re-run same revision/conversation with an EMPTY relation set: prior edge must be replaced.
    await store.recordFindingAnalysis(projectId, {
      conversationId,
      analysisRevision,
      findings: [
        { observationFingerprint: 'obs-root', finding: root },
        { observationFingerprint: 'obs-symptom', finding: symptom },
      ],
      causalRelations: [],
    });

    edges = await store.listCurrentCausalRelations(projectId, [rootRow.id, symptomRow.id]);
    expect(edges).toHaveLength(0);
  });

  it('D1 native batch rolls back atomically when one statement violates a constraint', async () => {
    // Driver-capability probe: is D1's batch() atomic? drizzle's db.batch() is a thin
    // wrapper over this exact binding. This tells us whether a batch-based finding CAS
    // can rely on all-or-nothing semantics, or must model conflict detection itself.
    const client = env.PROVON_META_DB;
    const orgId = uniq('orgbatch');
    const now = Date.now();
    const stmt = (id: string) =>
      client
        .prepare(
          `INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
           VALUES (?, ?, ?, 'standard', ?, ?)`,
        )
        .bind(id, uniq('slug'), 'batch atomicity probe', now, now);

    // Two statements: the second reuses the SAME primary key -> constraint failure.
    await expect(client.batch([stmt(orgId), stmt(orgId)])).rejects.toThrow(/UNIQUE|PRIMARY KEY/i);

    // If batch were not atomic, the first insert would have committed. It must not.
    const row = await client
      .prepare(`SELECT count(*) AS n FROM organizations WHERE id = ?`)
      .bind(orgId)
      .first();
    expect((row as { n: number }).n).toBe(0);
  });
});

describe('F) writes flow through the production adapter factory', () => {
  it('obtains findingStore from createMetaStoreApiAssemblyAdapters().createAnalysisStores() and writes', async () => {
    const projectId = await seedProject();
    const store = productionFindingStore();
    const input = findingInput({ clusterFingerprint: uniq('cluster-factory') });

    const created = await store.upsertFinding(projectId, input);
    const read = await store.getFinding(projectId, created.id);
    expect(read?.clusterFingerprint).toBe(input.clusterFingerprint);
    expect(read?.conversationOccurrences).toHaveLength(1);
  });
});
