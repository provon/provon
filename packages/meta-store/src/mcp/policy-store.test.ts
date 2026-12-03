import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleMcpPolicyStore } from './policy-store.js';

const ORG_ID = 'org-1';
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

describe('DrizzleMcpPolicyStore', () => {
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

  it('creates policies with effect/principal/scope and bumps policy_version in the same transaction', async () => {
    const policies = createDrizzleMcpPolicyStore({ db, now: () => 100 });

    // Default counter is 1 before any mutation.
    expect(await policies.getPolicyVersion(PROJECT_ID)).toBe(1);

    const allow = await policies.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      priority: 100,
      principalKind: 'api_key',
      principalRef: 'key_1',
      actions: ['read', 'invoke'],
      createdBy: 'user_1',
    });
    expect(allow).toMatchObject({
      effect: 'allow',
      priority: 100,
      principalKind: 'api_key',
      principalRef: 'key_1',
      actions: ['read', 'invoke'],
      serverIds: null,
      toolNames: null,
    });
    // Policy mutation moved the counter 1 -> 2.
    expect(await policies.getPolicyVersion(PROJECT_ID)).toBe(2);

    const deny = await policies.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'deny',
      priority: 0,
      principalKind: 'user',
      principalRef: 'user_2',
      serverIds: ['server_1'],
      toolNames: ['admin_tool'],
      actions: ['invoke'],
    });
    expect(deny.serverIds).toEqual(['server_1']);
    expect(deny.toolNames).toEqual(['admin_tool']);
    expect(await policies.getPolicyVersion(PROJECT_ID)).toBe(3);

    // Higher priority number sorts after lower priority (asc).
    const list = await policies.listPolicies({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
    });
    expect(list.map((entry) => entry.id)).toEqual([deny.id, allow.id]);
  });

  it('soft-deletes policies and bumps policy_version atomically', async () => {
    const policies = createDrizzleMcpPolicyStore({ db, now: () => 100 });
    const policy = await policies.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read'],
    });
    expect(await policies.getPolicyVersion(PROJECT_ID)).toBe(2);

    await policies.deletePolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      policyId: policy.id,
    });
    expect(
      await policies.listPolicies({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
      }),
    ).toHaveLength(0);
    expect(await policies.getPolicyVersion(PROJECT_ID)).toBe(3);
  });
});
