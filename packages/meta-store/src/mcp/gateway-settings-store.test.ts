import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectMcpGatewaySettings } from '../schema/project-mcp-gateway-settings.js';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleMcpGatewaySettingsStore } from './gateway-settings-store.js';

const PROJECT_ID = 'project-1';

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

describe('DrizzleMcpGatewaySettingsStore', () => {
  let client: Client;
  let dbPath: string;
  let db: ReturnType<typeof createMetaDb>;

  beforeEach(async () => {
    const meta = await setupMetaDb();
    client = meta.client;
    dbPath = meta.dbPath;
    db = meta.db;
  });

  afterEach(() => teardownMetaDb(client, dbPath));

  it('returns null for a project that has never toggled the switch', async () => {
    const store = createDrizzleMcpGatewaySettingsStore({ db });

    await expect(store.getSettings(PROJECT_ID)).resolves.toBeNull();
  });

  it('creates the row lazily on first pause and reads it back', async () => {
    const store = createDrizzleMcpGatewaySettingsStore({ db, now: () => 100 });

    const paused = await store.setEnabled(PROJECT_ID, false);
    expect(paused).toEqual({
      projectId: PROJECT_ID,
      enabled: false,
      createdAt: 100,
      updatedAt: 100,
    });
    await expect(store.getSettings(PROJECT_ID)).resolves.toEqual(paused);
  });

  it('resume flips enabled and bumps updatedAt without creating a second row', async () => {
    let clock = 100;
    const store = createDrizzleMcpGatewaySettingsStore({
      db,
      now: () => clock,
    });

    await store.setEnabled(PROJECT_ID, false);
    clock = 200;
    const resumed = await store.setEnabled(PROJECT_ID, true);

    expect(resumed.enabled).toBe(true);
    expect(resumed.createdAt).toBe(100);
    expect(resumed.updatedAt).toBe(200);

    // Still exactly one row for the project.
    const rows = await db.select().from(projectMcpGatewaySettings);
    expect(rows).toHaveLength(1);
  });
});
