import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { ForbiddenError, UnauthorizedError } from '@provon/auth/resolver';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleProjectApiKeyAuthResolver } from './project-api-key-auth-resolver.js';
import { hashProjectApiKey } from '@provon/auth/credentials/project-api-key-material';

describe('DrizzleProjectApiKeyAuthResolver', () => {
  it('resolves project API keys with a single SELECT on the hot path', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedProjectApiKey(client, {
      secretKey: 'sk_provon_project_single_select',
      capabilities: ['telemetry:ingest'],
    });
    const selectCounter = countSelects(client);
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(
      resolver.resolveSecretKey('sk_provon_project_single_select'),
    ).resolves.toMatchObject({
      actor: {
        apiKeyId: 'key_1',
        apiKeyScope: { type: 'project', projectId: 'project_1' },
      },
    });
    expect(selectCounter.count).toBe(1);
  });

  it('resolves project API keys as scoped capabilities and throttles last-used writes', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedProjectApiKey(client, {
      secretKey: 'sk_provon_valid',
      capabilities: ['telemetry:ingest'],
    });
    const db = createMetaDb(client);
    const tasks: Promise<void>[] = [];
    let now = 123_000;
    const resolver = new DrizzleProjectApiKeyAuthResolver(db, {
      now: () => now,
      runBackgroundTask: (task) => {
        tasks.push(task);
      },
    });

    const ctx = await resolver.resolveSecretKey('sk_provon_valid', 'project_1');
    expect(ctx.actor).toMatchObject({
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: ['telemetry:ingest'],
      apiKeyScope: { type: 'project', orgId: 'org_1', projectId: 'project_1' },
    });
    await drain(tasks);
    await expect(lastUsedAt(client)).resolves.toBe(123_000);

    now = 123_999;
    await resolver.resolveSecretKey('sk_provon_valid', 'project_1');
    expect(tasks).toHaveLength(0);
    await expect(lastUsedAt(client)).resolves.toBe(123_000);

    now = 183_001;
    await resolver.resolveSecretKey('sk_provon_valid', 'project_1');
    await drain(tasks);
    await expect(lastUsedAt(client)).resolves.toBe(183_001);
  });

  it('resolves project keys in the active access state', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedProjectApiKey(client, {
      secretKey: 'sk_provon_active',
      capabilities: ['telemetry:ingest'],
    });
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(resolver.resolveSecretKey('sk_provon_active', 'project_1')).resolves.toMatchObject(
      {
        actor: {
          accessState: 'active',
        },
      },
    );
  });

  it('rejects keys for soft-deleted projects', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedProjectApiKey(client, {
      secretKey: 'sk_provon_deleted',
      capabilities: ['telemetry:ingest'],
    });
    await client.execute("UPDATE projects SET deleted_at = 1 WHERE id = 'project_1'");
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(resolver.resolveSecretKey('sk_provon_deleted', 'project_1')).rejects.toThrow(
      UnauthorizedError,
    );
    await expect(resolver.resolveOrganizationSecretKey('sk_provon_deleted')).rejects.toThrow(
      UnauthorizedError,
    );
  });

  it('rejects project keys used against a different project', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedProjectApiKey(client, {
      secretKey: 'sk_provon_project_scoped',
      capabilities: ['telemetry:ingest'],
    });
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(
      resolver.resolveSecretKey('sk_provon_project_scoped', 'project_2'),
    ).rejects.toThrow(ForbiddenError);
  });

  it('resolves organization keys against any project in their organization', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedOrganizationApiKey(client, {
      secretKey: 'sk_provon_org',
      capabilities: ['telemetry:ingest'],
    });
    await client.executeMultiple(`
      INSERT INTO organizations (id, slug, name, created_at, updated_at)
      VALUES ('org_2', 'org-2', 'Other org', 1, 1);
      INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
      VALUES ('project_other', 'org_2', 'project-other', 'Other project', 1, 1);
    `);
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(resolver.resolveSecretKey('sk_provon_org')).rejects.toThrow(ForbiddenError);
    await expect(resolver.resolveSecretKey('sk_provon_org', 'project_other')).rejects.toThrow(
      ForbiddenError,
    );
    await expect(resolver.resolveSecretKey('sk_provon_org', 'project_1')).resolves.toMatchObject({
      organizationId: 'org_1',
      projectId: 'project_1',
      actor: {
        type: 'api_key',
        apiKeyId: 'key_1',
        apiKeyScope: { type: 'organization', orgId: 'org_1' },
      },
    });
  });

  it('resolves organization request contexts without a project target', async () => {
    const client = createTestClient();
    await createMinimalAuthSchema(client);
    await seedOrganizationApiKey(client, {
      secretKey: 'sk_provon_org_context',
      capabilities: ['telemetry:ingest'],
      keyId: 'key_org',
    });
    await seedApiKey(client, {
      secretKey: 'sk_provon_project_context',
      capabilities: ['telemetry:ingest'],
      scope: 'project',
      keyId: 'key_project',
    });
    const resolver = new DrizzleProjectApiKeyAuthResolver(createMetaDb(client));

    await expect(
      resolver.resolveOrganizationSecretKey('sk_provon_org_context'),
    ).resolves.toMatchObject({
      organizationId: 'org_1',
      actor: {
        type: 'api_key',
        apiKeyId: 'key_org',
        apiKeyScope: { type: 'organization', orgId: 'org_1' },
      },
    });
    await expect(
      resolver.resolveOrganizationSecretKey('sk_provon_project_context'),
    ).resolves.toMatchObject({
      organizationId: 'org_1',
      actor: {
        type: 'api_key',
        apiKeyId: 'key_project',
        apiKeyScope: { type: 'project', orgId: 'org_1', projectId: 'project_1' },
      },
    });
  });
});

function createTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-api-key-resolver-${randomUUID()}.db`)}`,
  });
}

async function createMinimalAuthSchema(client: Client): Promise<void> {
  await client.batch([
    `CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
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
      deleted_at INTEGER
    )`,
    `CREATE TABLE api_keys (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      scope TEXT NOT NULL DEFAULT 'org',
      project_id TEXT REFERENCES projects(id),
      capabilities TEXT NOT NULL DEFAULT '[]',
      hashed_secret_key TEXT NOT NULL UNIQUE,
      display_secret_key TEXT NOT NULL,
      note TEXT,
      created_by_user_id TEXT,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER,
      CONSTRAINT api_keys_scope_shape_check CHECK (
        (scope = 'org' AND project_id IS NULL)
        OR (scope = 'project' AND project_id IS NOT NULL)
      )
    )`,
  ]);
}

async function seedApiKey(
  client: Client,
  input: {
    secretKey: string;
    capabilities: string[];
    scope?: 'org' | 'project';
    keyId?: string;
  },
): Promise<void> {
  const scope = input.scope ?? 'project';
  const keyId = input.keyId ?? 'key_1';
  const hashedSecretKey = await hashProjectApiKey(input.secretKey);
  await client.batch([
    {
      sql: `INSERT OR IGNORE INTO organizations (id, slug, name, created_at, updated_at)
        VALUES ('org_1', 'org', 'Org', 1, 1)`,
      args: [],
    },
    {
      sql: `INSERT OR IGNORE INTO projects (id, org_id, slug, name, created_at, updated_at)
        VALUES ('project_1', 'org_1', 'project', 'Project', 1, 1)`,
      args: [],
    },
    {
      sql: `INSERT INTO api_keys (
          id, org_id, scope, project_id, capabilities, hashed_secret_key,
        display_secret_key, created_at
        ) VALUES (?, 'org_1', ?, ?, ?, ?, 'sk_provon...test', 1)`,
      args: [
        keyId,
        scope,
        scope === 'project' ? 'project_1' : null,
        JSON.stringify(input.capabilities),
        hashedSecretKey,
      ],
    },
  ]);
}

function seedProjectApiKey(
  client: Client,
  input: { secretKey: string; capabilities: string[] },
): Promise<void> {
  return seedApiKey(client, { ...input, scope: 'project' });
}

function seedOrganizationApiKey(
  client: Client,
  input: { secretKey: string; capabilities: string[]; keyId?: string },
): Promise<void> {
  return seedApiKey(client, { ...input, scope: 'org' });
}

async function lastUsedAt(client: Client): Promise<number | null> {
  const result = await client.execute("SELECT last_used_at FROM api_keys WHERE id = 'key_1'");
  const value = result.rows[0]?.['last_used_at'];
  return value === null || value === undefined ? null : Number(value);
}

async function drain(tasks: Promise<void>[]): Promise<void> {
  await Promise.all(tasks.splice(0));
}

function countSelects(client: Client): { readonly count: number } {
  let count = 0;
  const execute = client.execute.bind(client);
  client.execute = ((statement: Parameters<Client['execute']>[0]) => {
    const sql = typeof statement === 'string' ? statement : statement.sql;
    if (sql.trimStart().toLowerCase().startsWith('select')) count += 1;
    return execute(statement);
  }) as Client['execute'];
  return {
    get count() {
      return count;
    },
  };
}
