import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleDiagnosticBackfillStore } from './backfill-store.js';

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

function queuedInput(id: string, overrides: { ruleId?: string; createdAt?: number } = {}) {
  return {
    id,
    ruleId: overrides.ruleId ?? 'rule-1',
    startMs: 0,
    endMs: 1_000,
    maxConversations: 100,
    createdAt: overrides.createdAt ?? 10,
  };
}

describe('DrizzleDiagnosticBackfillStore', () => {
  let testClient: Awaited<ReturnType<typeof setupMetaDb>>;
  let store: DrizzleDiagnosticBackfillStore;

  beforeEach(async () => {
    testClient = await setupMetaDb();
    store = new DrizzleDiagnosticBackfillStore(testClient.db);
  });

  afterEach(() => {
    teardownMetaDb(testClient.client, testClient.dbPath);
  });

  it('tracks a sweep from queued through progress to completion', async () => {
    const queued = await store.upsertBackfill(projectId, queuedInput('backfill-1'));
    expect(queued).toMatchObject({
      status: 'queued',
      ruleId: 'rule-1',
      scannedConversations: 0,
    });

    // Idempotent re-enqueue keeps the original record.
    await expect(
      store.upsertBackfill(projectId, queuedInput('backfill-1', { ruleId: 'rule-1' })),
    ).resolves.toMatchObject({ createdAt: 10 });

    const advanced = await store.advanceBackfill(projectId, 'backfill-1', {
      scannedConversations: 25,
      runsCreated: 3,
      page: 0,
    });
    expect(advanced).toMatchObject({ status: 'running', scannedConversations: 25, runsCreated: 3 });
    expect(advanced?.startedAt).not.toBeNull();

    const completed = await store.completeBackfill(
      projectId,
      'backfill-1',
      { scannedConversations: 50, runsCreated: 6, page: 1 },
      900,
    );
    expect(completed).toMatchObject({ status: 'completed', scannedConversations: 50 });
    expect(completed?.finishedAt).toBe(900);
  });

  it('marks failed sweeps with an error message', async () => {
    await store.upsertBackfill(projectId, queuedInput('backfill-2'));
    const failed = await store.failBackfill(projectId, 'backfill-2', 'boom', 80);
    expect(failed).toMatchObject({ status: 'failed', errorMessage: 'boom', finishedAt: 80 });
  });

  it('lists sweeps newest first and filters by rule', async () => {
    await store.upsertBackfill(projectId, queuedInput('bf-rule-a', { createdAt: 10 }));
    await store.upsertBackfill(projectId, queuedInput('bf-rule-b', { ruleId: 'rule-2' }));
    const ruleA = await store.listBackfills(projectId, { ruleId: 'rule-1' });
    expect(ruleA.map((row) => row.id)).toEqual(['bf-rule-a']);
    const ruleB = await store.listBackfills(projectId, { ruleId: 'rule-2' });
    expect(ruleB.map((row) => row.ruleId)).toEqual(['rule-2']);
    expect(await store.listBackfills(projectId)).toHaveLength(2);
  });
});
