import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleBackgroundCoordinatorLeaseStore } from './coordinator-lease-store.js';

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

describe('DrizzleBackgroundCoordinatorLeaseStore', () => {
  let client: Client;
  let dbPath: string;
  let store: DrizzleBackgroundCoordinatorLeaseStore;

  beforeEach(async () => {
    const meta = await setupMetaDb();
    client = meta.client;
    dbPath = meta.dbPath;
    store = new DrizzleBackgroundCoordinatorLeaseStore(meta.db);
  });

  afterEach(() => teardownMetaDb(client, dbPath));

  it('allows only one owner and permits takeover after expiry', async () => {
    await expect(
      store.acquire({
        coordinatorKey: 'maintenance',
        ownerId: 'node-a',
        leaseMs: 100,
        scheduleEveryMs: 1_000,
        nowMs: 10,
      }),
    ).resolves.toBe(true);
    await expect(
      store.acquire({
        coordinatorKey: 'maintenance',
        ownerId: 'node-b',
        leaseMs: 100,
        scheduleEveryMs: 1_000,
        nowMs: 50,
      }),
    ).resolves.toBe(false);
    await store.release({ coordinatorKey: 'maintenance', ownerId: 'node-a', nowMs: 60 });
    await expect(
      store.acquire({
        coordinatorKey: 'maintenance',
        ownerId: 'node-b',
        leaseMs: 100,
        scheduleEveryMs: 1_000,
        nowMs: 110,
      }),
    ).resolves.toBe(false);
    await expect(
      store.acquire({
        coordinatorKey: 'maintenance',
        ownerId: 'node-b',
        leaseMs: 100,
        scheduleEveryMs: 1_000,
        nowMs: 1_010,
      }),
    ).resolves.toBe(true);
  });

  it('fences stale renewal and release by owner id', async () => {
    await store.acquire({
      coordinatorKey: 'maintenance',
      ownerId: 'node-a',
      leaseMs: 100,
      scheduleEveryMs: 1_000,
      nowMs: 10,
    });
    await expect(
      store.renew({ coordinatorKey: 'maintenance', ownerId: 'node-b', leaseMs: 100, nowMs: 20 }),
    ).resolves.toBe(false);
    await expect(store.release({ coordinatorKey: 'maintenance', ownerId: 'node-b' })).resolves.toBe(
      false,
    );
    await expect(
      store.renew({ coordinatorKey: 'maintenance', ownerId: 'node-a', leaseMs: 100, nowMs: 20 }),
    ).resolves.toBe(true);
    await expect(store.release({ coordinatorKey: 'maintenance', ownerId: 'node-a' })).resolves.toBe(
      true,
    );
  });
});
