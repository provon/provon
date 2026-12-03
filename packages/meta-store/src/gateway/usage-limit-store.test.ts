import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleGatewayUsagePolicyStore } from './usage-limit-store.js';

describe('DrizzleGatewayUsagePolicyStore', () => {
  it('manages policies without owning runtime usage state', async () => {
    const client = createTestClient();
    await createMinimalUsageLimitSchema(client);
    await seedProject(client);
    const store = createDrizzleGatewayUsagePolicyStore({ db: createMetaDb(client) });

    const created = await store.createPolicy({
      organizationId: 'org_1',
      projectId: 'project_1',
      apiKeyId: null,
      model: 'gpt-4o-mini',
      metric: 'tokens',
      mode: 'rate_limit',
      limitValue: 100,
      windowPolicy: 'minute',
    });

    await expect(
      store.listActivePolicies({
        organizationId: 'org_1',
        projectId: 'project_1',
        apiKeyId: null,
        model: 'gpt-4o-mini',
        nowMs: 65_000,
      }),
    ).resolves.toMatchObject([{ id: created.id, metric: 'tokens', limitValue: 100 }]);

    await store.updatePolicy({
      organizationId: 'org_1',
      projectId: 'project_1',
      policyId: created.id,
      limitValue: 200,
    });

    await expect(
      store.listPolicies({ organizationId: 'org_1', projectId: 'project_1' }),
    ).resolves.toMatchObject([{ id: created.id, limitValue: 200 }]);

    await store.deletePolicy({
      organizationId: 'org_1',
      projectId: 'project_1',
      policyId: created.id,
    });

    await expect(
      store.listActivePolicies({
        organizationId: 'org_1',
        projectId: 'project_1',
        apiKeyId: null,
        model: 'gpt-4o-mini',
        nowMs: 65_000,
      }),
    ).resolves.toEqual([]);
  });

  it('stores cost policy limits as USD nanos', async () => {
    const client = createTestClient();
    await createMinimalUsageLimitSchema(client);
    await seedProject(client);
    const store = createDrizzleGatewayUsagePolicyStore({ db: createMetaDb(client) });

    const created = await store.createPolicy({
      organizationId: 'org_1',
      projectId: 'project_1',
      apiKeyId: null,
      model: null,
      metric: 'cost_usd',
      mode: 'budget',
      limitValue: 1.25,
      windowPolicy: 'month',
    });

    await expect(
      store.listPolicies({ organizationId: 'org_1', projectId: 'project_1' }),
    ).resolves.toMatchObject([{ id: created.id, metric: 'cost_usd', limitValue: 1.25 }]);

    await expect(policyLimitColumns(client, created.id)).resolves.toEqual({
      limit_units: null,
      limit_usd_nanos: 1_250_000_000,
    });
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-usage-limits-${randomUUID()}.db`)}`,
  });
}

async function createMinimalUsageLimitSchema(client: Client): Promise<void> {
  await client.batch([
    `CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      raw_payload_retention_days INTEGER NOT NULL DEFAULT 30,
      archive_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(id, org_id)
    )`,
    `CREATE TABLE api_keys (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      project_id TEXT NOT NULL,
      hashed_secret_key TEXT NOT NULL UNIQUE,
      display_secret_key TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE gateway_usage_policies (
      id TEXT PRIMARY KEY NOT NULL,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON UPDATE cascade ON DELETE cascade,
      project_id TEXT REFERENCES projects(id) ON UPDATE cascade ON DELETE cascade,
      api_key_id TEXT REFERENCES api_keys(id) ON UPDATE cascade ON DELETE cascade,
      model TEXT,
      metric TEXT NOT NULL,
      mode TEXT NOT NULL,
      limit_units INTEGER,
      limit_usd_nanos INTEGER,
      window_policy TEXT NOT NULL,
      custom_window_seconds INTEGER,
      timezone TEXT DEFAULT 'UTC' NOT NULL,
      enabled INTEGER DEFAULT true NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
  ]);
}

async function policyLimitColumns(
  client: Client,
  policyId: string,
): Promise<{ limit_units: number | null; limit_usd_nanos: number | null }> {
  const row = await client
    .execute({
      sql: 'SELECT limit_units, limit_usd_nanos FROM gateway_usage_policies WHERE id = ?',
      args: [policyId],
    })
    .then((result) => result.rows[0]);
  if (!row) throw new Error('Policy not found');
  return {
    limit_units:
      row['limit_units'] === null || row['limit_units'] === undefined
        ? null
        : Number(row['limit_units']),
    limit_usd_nanos:
      row['limit_usd_nanos'] === null || row['limit_usd_nanos'] === undefined
        ? null
        : Number(row['limit_usd_nanos']),
  };
}

async function seedProject(client: Client): Promise<void> {
  await client.batch([
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org_1', 'org-1', 'Org 1', 0, 0)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project_1', 'org_1', 'project-1', 'Project 1', 0, 0)`,
  ]);
}
