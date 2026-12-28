import { randomUUID } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';

const migrationDirectory = new URL('../../drizzle/', import.meta.url);
const databasePaths: string[] = [];
const expectedTables = [
  'agent_execution_events',
  'agent_executions',
  'agent_task_comments',
  'agent_task_messages',
  'agent_task_questions',
  'agent_task_runs',
  'agent_task_watch_events',
  'agent_task_watches',
  'agent_tasks',
  'api_keys',
  'auth_accounts',
  'auth_email_tokens',
  'auth_password_credentials',
  'background_coordinator_leases',
  'check_backfills',
  'dashboard_widgets',
  'dashboards',
  'finding_conversations',
  'finding_handoffs',
  'finding_observation_relations',
  'finding_review_history',
  'finding_work_items',
  'findings',
  'gateway_provider_credentials',
  'gateway_provider_key_model_bindings',
  'gateway_provider_keys',
  'gateway_usage_policies',
  'mcp_access_policies',
  'mcp_credential_audit_events',
  'mcp_revisions',
  'mcp_server_credentials',
  'mcp_servers',
  'mcp_tools',
  'memories',
  'model_pricing_definitions',
  'model_pricing_prices',
  'model_pricing_tiers',
  'organization_invitations',
  'organization_memberships',
  'organization_telemetry_retention_states',
  'organizations',
  'playground_agents',
  'playgrounds',
  'project_gateway_settings',
  'project_integrations',
  'project_mcp_gateway_settings',
  'project_memberships',
  'project_task_source_folders',
  'projects',
  'question_answers',
  'questions',
  'rule_family_settings',
  'rules',
  'task_runners',
  'user_access_grants',
  'user_authorization_codes',
  'users',
  'webhook_deliveries',
  'webhook_endpoints',
];

afterEach(async () => {
  await Promise.all(databasePaths.splice(0).map((path) => rm(path, { force: true })));
});

describe('meta-store migrations', () => {
  it('applies the complete migration chain', async () => {
    const files = await migrationFiles();
    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files[0]).toMatch(/^0000_.+\.sql$/);

    const client = createTestClient();
    try {
      for (const file of files) await applyMigration(client, file);

      const tables = await client.execute(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `);
      expect(tables.rows.map((row) => row['name'])).toEqual(expectedTables);

      const findingColumns = await client.execute('PRAGMA table_info(findings)');
      const findingColumnRows = findingColumns.rows as Record<string, unknown>[];
      const findingColumnNames = findingColumnRows.map((row) => row['name']);
      expect(findingColumnNames).toContain('dismissal_reason');
      for (const columnName of ['category_key', 'admission_source']) {
        const column = findingColumnRows.find((row) => row['name'] === columnName);
        expect(column, columnName).toBeDefined();
        expect(column!['notnull'], `${columnName} NOT NULL`).toBe(1);
      }

      const findingsSchema = await client.execute(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'findings'`,
      );
      expect(findingsSchema.rows[0]?.['sql']).toContain('findings_admission_source_check');

      expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([]);
      expect((await client.execute('PRAGMA integrity_check')).rows).toEqual([
        expect.objectContaining({ integrity_check: 'ok' }),
      ]);
      await expectMcpSchema(client);
    } finally {
      client.close();
    }
  });

  it('excludes unsupported MCP record shapes under the squashed baseline while preserving valid federation data', async () => {
    const files = await migrationFiles();
    // The repository ships one squashed baseline: unsupported legacy MCP record
    // shapes are excluded by the baseline schema itself, not pruned by a
    // follow-up migration.
    expect(files.length).toBe(1);

    const client = createTestClient();
    try {
      await applyMigration(client, files[0]!);
      await client.executeMultiple(`
        INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
        VALUES ('org_migration', 'org-migration', 'Migration org', 'standard', 0, 0);
        INSERT INTO projects (id, org_id, slug, name, description, raw_payload_retention_days, archive_enabled, created_at, updated_at)
        VALUES ('project_migration', 'org_migration', 'project-migration', 'Migration project', '', 30, 1, 0, 0);
        INSERT INTO mcp_servers (id, org_id, project_id, display_name, source_kind, base_url, enabled, connection_status, created_at, updated_at)
        VALUES ('server_http', 'org_migration', 'project_migration', 'HTTP', 'mcp', 'https://example.test/mcp', 1, 'reachable', 0, 0);
        INSERT INTO mcp_server_credentials (id, org_id, project_id, server_id, label, kind, auth_method, role, encrypted_secret, enabled, created_at, updated_at)
        VALUES ('credential_http', 'org_migration', 'project_migration', 'server_http', 'HTTP token', 'static_secret', 'authorization_bearer', 'primary', 'sealed', 1, 0, 0);
        INSERT INTO mcp_tools (id, org_id, project_id, server_id, normalized_tool_name, title, description, input_schema_json, publish_state, catalog_version, created_at, updated_at)
        VALUES ('tool_http', 'org_migration', 'project_migration', 'server_http', 'http_tool', 'HTTP tool', '', '{}', 'published', 1, 0, 0);
      `);

      // Valid federation data persists under the baseline unchanged.
      expect((await client.execute('SELECT id FROM mcp_servers ORDER BY id')).rows).toEqual([
        expect.objectContaining({ id: 'server_http' }),
      ]);
      expect(
        (await client.execute('SELECT id FROM mcp_server_credentials ORDER BY id')).rows,
      ).toEqual([expect.objectContaining({ id: 'credential_http' })]);
      expect((await client.execute('SELECT id FROM mcp_tools ORDER BY id')).rows).toEqual([
        expect.objectContaining({ id: 'tool_http' }),
      ]);

      // Legacy shapes are structurally impossible: transport-specific columns are gone,
      // the credential auth_kind axis is gone, and tools cannot float without a
      // server_id or carry a legacy source label.
      const serverCols = (await client.execute('PRAGMA table_info(mcp_servers)')).rows as Record<
        string,
        unknown
      >[];
      expect(serverCols.map((row) => row['name'])).not.toContain('transport');
      expect(serverCols.map((row) => row['name'])).not.toContain('stdio_profile');
      const credentialCols = (await client.execute('PRAGMA table_info(mcp_server_credentials)'))
        .rows as Record<string, unknown>[];
      const credentialColNames = credentialCols.map((row) => row['name']);
      expect(credentialColNames).not.toContain('auth_kind');
      expect(credentialColNames).not.toContain('priority');
      expect(credentialColNames).toContain('auth_method');
      expect(credentialColNames).toContain('role');
      const toolsCols = (await client.execute('PRAGMA table_info(mcp_tools)')).rows as Record<
        string,
        unknown
      >[];
      expect(toolsCols.map((row) => row['name'])).not.toContain('source');
      const serverId = toolsCols.find((row) => row['name'] === 'server_id');
      expect(serverId?.['notnull']).toBe(1);

      expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([]);
    } finally {
      client.close();
    }
  });
});

async function expectMcpSchema(client: Client): Promise<void> {
  for (const table of [
    'mcp_servers',
    'mcp_server_credentials',
    'mcp_credential_audit_events',
    'mcp_tools',
    'mcp_access_policies',
    'mcp_revisions',
  ]) {
    const cols = await client.execute(`PRAGMA table_info(${table})`);
    expect(cols.rows.length).toBeGreaterThan(0);
  }

  const serversCols = (await client.execute('PRAGMA table_info(mcp_servers)')).rows as Record<
    string,
    unknown
  >[];
  for (const name of [
    'org_id',
    'project_id',
    'display_name',
    'source_kind',
    'connection_status',
    'enabled',
  ]) {
    expect(serversCols.map((row) => row['name'])).toContain(name);
  }

  const toolsCols = (await client.execute('PRAGMA table_info(mcp_tools)')).rows as Record<
    string,
    unknown
  >[];
  for (const name of ['server_id', 'normalized_tool_name', 'publish_state', 'catalog_version']) {
    expect(toolsCols.map((row) => row['name'])).toContain(name);
  }

  const indexes = await client.execute(
    `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_mcp_tools_%'`,
  );
  const indexNames = (indexes.rows as Record<string, unknown>[]).map((row) => row['name']);
  expect(indexNames).toContain('idx_mcp_tools_project_tool_unique');
  expect(indexNames).not.toContain('idx_mcp_tools_server_tool_unique');
  expect(indexNames).not.toContain('idx_mcp_tools_hosted_tool_unique');
  expect(toolsCols.map((row) => row['name'])).not.toContain('source');
  const serverId = toolsCols.find((row) => row['name'] === 'server_id');
  expect(serverId?.['notnull']).toBe(1);
  const credentialCols = (await client.execute('PRAGMA table_info(mcp_server_credentials)'))
    .rows as Record<string, unknown>[];
  const credentialColNames = credentialCols.map((row) => row['name']);
  expect(credentialColNames).not.toContain('auth_kind');
  expect(credentialColNames).not.toContain('priority');

  // The version counter table must seed at v1 for a fresh project the stores
  // bump on every policy/catalog mutation.
  const versions = await client.execute(
    `SELECT policy_version, catalog_version FROM mcp_revisions LIMIT 1`,
  );
  expect(versions.rows.length).toBe(0);
}

function createTestClient(): Client {
  const path = join(tmpdir(), `provon-meta-store-migration-${randomUUID()}.db`);
  databasePaths.push(path);
  return createClient({ url: `file:${path}` });
}

async function migrationFiles(): Promise<string[]> {
  return (await readdir(migrationDirectory)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
}

async function applyMigration(client: Client, file: string): Promise<void> {
  const sql = await readFile(new URL(file, migrationDirectory), 'utf8');
  await client.executeMultiple(sql.replaceAll('--> statement-breakpoint', ''));
}
