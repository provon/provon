import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mcpTools } from '../schema/mcp.js';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleMcpCatalogStore } from './catalog-store.js';
import { createDrizzleMcpServerStore } from './server-store.js';

const ORG_ID = 'org-1';
const PROJECT_ID = 'project-1';
const CREDENTIAL_SECRET_KEY = 'test-integration-secret-key';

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

describe('DrizzleMcpCatalogStore', () => {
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

  it('bumps catalog_version on upsert and keeps one active row per project tool name', async () => {
    const servers = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => 100,
    });
    const catalog = createDrizzleMcpCatalogStore({ db, now: () => 100 });

    const server = await servers.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'openapi',
    });

    // First catalog mutation moves the version counter from default 1 to 2.
    const tool = await catalog.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'list_orders',
      title: 'List orders',
      inputSchema: { type: 'object' },
      lastSyncedAt: 100,
    });
    expect(tool.publishState).toBe('draft');
    expect(tool.catalogVersion).toBe(2);
    expect(await catalog.getCatalogVersion(PROJECT_ID)).toBe(2);

    // Re-upserting the same tool updates in place and bumps again.
    const refreshed = await catalog.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'list_orders',
      title: 'List orders (renamed)',
      lastSyncedAt: 200,
    });
    expect(refreshed.id).toBe(tool.id);
    expect(refreshed.title).toBe('List orders (renamed)');
    expect(refreshed.catalogVersion).toBe(3);

    const rows = await db.select().from(mcpTools);
    expect(rows.filter((row) => row.normalizedToolName === 'list_orders')).toHaveLength(1);
  });

  it('rejects a tool name already owned by another server in the same project', async () => {
    const servers = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => 100,
    });
    const catalog = createDrizzleMcpCatalogStore({ db, now: () => 100 });
    const first = await servers.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'First upstream',
      sourceKind: 'mcp',
    });
    const second = await servers.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Second upstream',
      sourceKind: 'mcp',
    });

    await catalog.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: first.id,
      normalizedToolName: 'read_findings',
      title: 'Read findings',
    });

    await expect(
      catalog.upsertTool({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: second.id,
        normalizedToolName: 'read_findings',
        title: 'Read findings elsewhere',
      }),
    ).rejects.toThrow(/already owned by another server/i);
  });

  it('reads one active tool by its project-wide name and excludes it after deletion', async () => {
    const servers = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => 100,
    });
    const server = await servers.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const catalog = createDrizzleMcpCatalogStore({ db, now: () => 100 });
    const tool = await catalog.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'read_findings',
      title: 'Read findings',
    });
    // upsert bumped 1 -> 2.
    expect(tool.catalogVersion).toBe(2);

    const published = await catalog.setPublishState({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      toolId: tool.id,
      publishState: 'published',
    });
    expect(published.publishState).toBe('published');
    expect(published.catalogVersion).toBe(3);
    expect(await catalog.getCatalogVersion(PROJECT_ID)).toBe(3);

    // Published discovery view only exposes published tools.
    const publishedList = await catalog.listTools({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      publishState: 'published',
    });
    expect(publishedList).toHaveLength(1);

    await expect(
      catalog.getToolByName({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        normalizedToolName: 'read_findings',
      }),
    ).resolves.toMatchObject({ id: tool.id, normalizedToolName: 'read_findings' });

    await catalog.deleteTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      toolId: tool.id,
    });
    expect(
      await catalog.listTools({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
      }),
    ).toHaveLength(0);
    expect(await catalog.getCatalogVersion(PROJECT_ID)).toBe(4);
    await expect(
      catalog.getToolByName({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        normalizedToolName: 'read_findings',
      }),
    ).resolves.toBeNull();
  });
});
