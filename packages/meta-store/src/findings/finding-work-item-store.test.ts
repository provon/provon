import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExternalFindingWorkItemSnapshot } from '@provon/diagnostics/work-items';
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

describe('DrizzleFindingWorkItemStore', () => {
  let testClient: Awaited<ReturnType<typeof setupMetaDb>>;
  let store: DrizzleFindingWorkItemStore;

  beforeEach(async () => {
    testClient = await setupMetaDb();
    const db = testClient.db;
    await new DrizzleFindingStore(db).upsertFinding(projectId, {
      id: 'finding-1',
      clusterFingerprint: 'cluster-1',
      fingerprintVersion: 'finding-cluster-v1',
      conversationId: null,
      traceId: null,
      severity: 'high',
      score: 0.8,
      confidence: 0.9,
      title: 'Finding',
      summary: null,
      rootCauseSummary: null,
      suggestedFix: null,
      diagnosticAnchor: null,
      evidenceRefs: [],
      evidenceWindow: { startMs: 1, endMs: 2 },
      metadata: {},
      categoryKey: 'runtime-interruption',
      admissionSource: 'deterministic',
      analysisRevision: 'revision-1',
      evidenceSnapshotRevision: null,
      evidenceThroughMs: 2,
      detectedAt: 2,
      recordedAt: 1,
    });
    store = new DrizzleFindingWorkItemStore(db);
  });

  afterEach(() => teardownMetaDb(testClient.client, testClient.dbPath));

  it('completes a handoff into a work item and atomically replaces the primary item', async () => {
    await createAndComplete('handoff-1', 'work-item-1', 'github', 10);

    await expect(
      store.createHandoff(projectId, {
        id: 'handoff-2',
        findingId: 'finding-1',
        provider: 'jira',
        destination: { projectKey: 'ENG' },
        replacesWorkItemId: 'work-item-1',
        createdAt: 20,
      }),
    ).resolves.toMatchObject({ created: true, handoff: { status: 'pending' } });
    await store.claimHandoff(projectId, 'handoff-2', {
      claimToken: 'claim-2',
      claimedAt: 21,
      claimExpiresAt: 100,
    });
    await expect(
      store.completeHandoff(projectId, 'handoff-2', {
        workItemId: 'work-item-2',
        claimToken: 'claim-2',
        completedAt: 22,
        snapshot: snapshot({ externalId: '84', externalKey: 'ENG-84' }),
      }),
    ).resolves.toMatchObject({ id: 'work-item-2', provider: 'jira', isPrimary: true });
    await expect(store.get(projectId, 'work-item-1')).resolves.toMatchObject({ isPrimary: false });
  });

  it('keeps creation claims on handoffs and allows takeover after expiry', async () => {
    await store.createHandoff(projectId, {
      id: 'handoff-1',
      findingId: 'finding-1',
      provider: 'github',
      destination: {},
      replacesWorkItemId: null,
      createdAt: 10,
    });
    await expect(
      store.claimHandoff(projectId, 'handoff-1', {
        claimToken: 'claim-1',
        claimedAt: 11,
        claimExpiresAt: 100,
      }),
    ).resolves.toMatchObject({ id: 'handoff-1' });
    await expect(
      store.claimHandoff(projectId, 'handoff-1', {
        claimToken: 'claim-2',
        claimedAt: 50,
        claimExpiresAt: 200,
      }),
    ).resolves.toBeNull();
    await expect(
      store.claimHandoff(projectId, 'handoff-1', {
        claimToken: 'claim-2',
        claimedAt: 150,
        claimExpiresAt: 300,
      }),
    ).resolves.toMatchObject({ claimToken: 'claim-2' });
  });

  it('does not apply an out-of-order work item snapshot', async () => {
    await createAndComplete('handoff-1', 'work-item-1', 'github', 10);
    await expect(
      store.updateSnapshot(projectId, 'work-item-1', {
        syncedAt: 13,
        snapshot: snapshot({ remoteUpdatedAt: 10, status: 'done' }),
      }),
    ).resolves.toMatchObject({ remoteUpdatedAt: 12, status: 'todo' });
    await expect(
      store.updateSnapshot(projectId, 'work-item-1', {
        syncedAt: 14,
        snapshot: snapshot({ remoteUpdatedAt: 20, status: 'done' }),
      }),
    ).resolves.toMatchObject({ remoteUpdatedAt: 20, status: 'done' });
  });

  async function createAndComplete(
    handoffId: string,
    workItemId: string,
    provider: 'github' | 'jira',
    createdAt: number,
  ) {
    await store.createHandoff(projectId, {
      id: handoffId,
      findingId: 'finding-1',
      provider,
      destination: {},
      replacesWorkItemId: null,
      createdAt,
    });
    await store.claimHandoff(projectId, handoffId, {
      claimToken: `claim-${handoffId}`,
      claimedAt: createdAt + 1,
      claimExpiresAt: 100,
    });
    return store.completeHandoff(projectId, handoffId, {
      workItemId,
      claimToken: `claim-${handoffId}`,
      completedAt: createdAt + 2,
      snapshot: snapshot(),
    });
  }
});

function snapshot(
  overrides: Partial<ExternalFindingWorkItemSnapshot> = {},
): ExternalFindingWorkItemSnapshot {
  return {
    destination: { owner: 'acme', repo: 'app' },
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://github.com/acme/app/issues/42',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    remoteUpdatedAt: 12,
    verification: 'unverified',
    ...overrides,
  };
}
