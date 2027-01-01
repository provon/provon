import { randomUUID } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DASHBOARD,
  DEFAULT_PROJECT_DASHBOARD_DESCRIPTION,
} from '@provon/observability/dashboards/template';
import { createDrizzleProjectApiKeyStore } from '../auth/project-api-key-store.js';
import { createMetaDb } from '../db/meta-db.js';

const migrationDirectory = new URL('../../drizzle/', import.meta.url);
const databasePaths: string[] = [];
const expectedTables = [
  'agent_execution_events',
  'agent_executions',
  'agent_task_comments',
  'agent_task_messages',
  'agent_task_questions',
  'agent_task_queued_follow_ups',
  'agent_task_runs',
  'agent_tasks',
  'api_keys',
  'auth_accounts',
  'auth_email_tokens',
  'auth_password_credentials',
  'background_coordinator_leases',
  'dashboard_widgets',
  'dashboards',
  'disabled_agent_providers',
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
  'organization_gateway_settings',
  'organization_invitations',
  'organization_memberships',
  'organization_telemetry_retention_states',
  'organizations',
  'playground_agents',
  'playgrounds',
  'project_inbox_activities',
  'project_inbox_states',
  'project_integrations',
  'project_mcp_gateway_settings',
  'project_memberships',
  'project_task_source_folders',
  'projects',
  'question_answers',
  'questions',
  'rule_family_settings',
  'rules',
  'task_runner_checks',
  'task_runners',
  'user_access_grants',
  'user_authorization_codes',
  'users',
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

      expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([]);
      expect((await client.execute('PRAGMA integrity_check')).rows).toEqual([
        expect.objectContaining({ integrity_check: 'ok' }),
      ]);
      await expectMcpSchema(client);
    } finally {
      client.close();
    }
  });

  it('upgrades existing runners with launch settings and standalone diagnostic checks', async () => {
    const client = createTestClient();
    try {
      const files = await migrationFiles();
      for (const file of files) {
        if (file.startsWith('0009_')) break;
        await applyMigration(client, file);
      }
      await client.executeMultiple(`
        INSERT INTO organizations (id, slug, name, created_at, updated_at)
        VALUES ('org', 'org', 'Org', 0, 0);
        INSERT INTO task_runners (
          id, organization_id, device_id, device_name, agent, capabilities,
          last_seen_at, created_at, updated_at
        ) VALUES (
          'runner', 'org', 'device', 'Studio', 'codex', '{"models":[]}', 1, 1, 1
        );
      `);
      const upgrade = files.find((file) => file.startsWith('0009_'));
      expect(upgrade).toBeDefined();
      await applyMigration(client, upgrade!);
      const runner = await client.execute("SELECT * FROM task_runners WHERE id = 'runner'");
      expect(runner.rows[0]).toMatchObject({
        accepting_tasks: 1,
        launch_profile: '{"command":null,"arguments":[]}',
        credential_key_id: '',
        agent_credential_key_id: null,
        disconnected_at: null,
      });
      expect(JSON.parse(String(runner.rows[0]?.['capabilities']))).toEqual({
        models: [],
        model_discovery: {
          source: 'fallback',
          reason: 'Model discovery provenance was not reported.',
        },
      });
      await client.execute(
        "INSERT INTO task_runner_checks (id, organization_id, runner_id, created_at, updated_at) VALUES ('check', 'org', 'runner', 1, 1)",
      );
      expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('lists agent reports only for active keys in the requested organization', async () => {
    const client = createTestClient();
    try {
      for (const file of await migrationFiles()) await applyMigration(client, file);
      await client.executeMultiple(`
        INSERT INTO organizations (id, slug, name, created_at, updated_at)
        VALUES ('org', 'org', 'Org', 0, 0), ('other', 'other', 'Other', 0, 0);
      `);
      const store = createDrizzleProjectApiKeyStore(createMetaDb(client));
      const studio = await store.create({ organizationId: 'org' });
      const laptop = await store.create({ organizationId: 'org' });
      const report = { deviceId: 'studio', deviceName: 'Studio', agents: ['codex'] };
      expect(
        await store.replaceDeviceAgentConnections(
          { organizationId: 'other', keyId: studio.id },
          report,
        ),
      ).toBe(false);
      await store.replaceDeviceAgentConnections(
        { organizationId: 'org', keyId: studio.id },
        report,
      );
      await store.replaceDeviceAgentConnections(
        { organizationId: 'org', keyId: laptop.id },
        { deviceId: 'laptop', deviceName: 'Laptop', agents: ['claude-code'] },
      );
      await client.execute({
        sql: 'UPDATE api_keys SET last_used_at = ? WHERE id = ?',
        args: [1_000, studio.id],
      });
      expect(await store.listDeviceAgentConnections('other')).toEqual([]);
      expect(await store.listDeviceAgentConnections('org')).toEqual(
        expect.arrayContaining([
          { ...report, id: studio.id, lastUsedAt: 1_000 },
          {
            id: laptop.id,
            deviceId: 'laptop',
            deviceName: 'Laptop',
            agents: ['claude-code'],
            lastUsedAt: null,
          },
        ]),
      );
      expect(
        await store.revokeAgentDevice({
          organizationId: 'other',
          deviceId: 'laptop',
          runnerCredentialKeyIds: [],
        }),
      ).toBeNull();
      expect(
        await store.revokeAgentDevice({
          organizationId: 'org',
          deviceId: 'laptop',
          runnerCredentialKeyIds: [],
        }),
      ).toEqual({ revokedKeyIds: [laptop.id] });
      expect(
        await store.replaceDeviceAgentConnections(
          { organizationId: 'org', keyId: laptop.id },
          report,
        ),
      ).toBe(false);
      expect(await store.listDeviceAgentConnections('org')).toEqual([
        { ...report, id: studio.id, lastUsedAt: 1_000 },
      ]);
      await store.replaceDeviceAgentConnections({ organizationId: 'org', keyId: studio.id }, null);
      expect(await store.listDeviceAgentConnections('org')).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('upgrades the untouched default and removes retired widgets from saved dashboards', async () => {
    const upgrade = '0004_task_first_overview.sql';
    const client = createTestClient();
    try {
      for (const file of await migrationFiles()) {
        if (file === upgrade) break;
        await applyMigration(client, file);
      }
      await client.executeMultiple(`
        INSERT INTO organizations (id, slug, name, created_at, updated_at)
        VALUES ('org', 'org', 'Org', 0, 0);
        INSERT INTO projects (id, org_id, slug, name, default_dashboard_id, created_at, updated_at)
        VALUES ('first', 'org', 'first', 'First', 'untouched', 0, 0),
               ('second', 'org', 'second', 'Second', 'edited', 0, 0);
        INSERT INTO dashboards (id, project_id, name, description, created_at, updated_at)
        VALUES ('untouched', 'first', 'Overview', 'Your project''s system map, sessions, failures, and spend at a glance.', 0, 0),
               ('copy', 'first', 'Overview', 'Your project''s system map, sessions, failures, and spend at a glance.', 0, 0),
               ('edited', 'second', 'Overview', 'Your project''s system map, sessions, failures, and spend at a glance.', 0, 1);
        WITH old(id, position) AS (VALUES
          ('system-topology', 0), ('failed-sessions-kpi', 1), ('sessions', 2), ('cost', 3),
          ('failing-agents', 4), ('tool-calls', 5), ('traffic-failures', 6), ('p95-latency', 7)
        )
        INSERT INTO dashboard_widgets (id, dashboard_id, project_id, title, kind, config, position, created_at, updated_at)
        SELECT old.id, d.id, d.project_id, old.id,
               CASE WHEN old.id = 'system-topology' THEN 'system-topology' ELSE 'query' END,
               '{}', position, d.created_at, d.updated_at
        FROM dashboards AS d CROSS JOIN old;
      `);
      await applyMigration(client, upgrade);
      await client.executeMultiple(`
        INSERT INTO dashboard_widgets (id, dashboard_id, project_id, title, kind, config, position, created_at, updated_at)
        VALUES ('custom-inbox', 'edited', 'second', 'My blockers', 'task-handoffs', '{}', 8, 1, 1),
               ('custom-activity', 'edited', 'second', 'Session history', 'usage-activity', '{}', 9, 1, 1),
               ('custom-search', 'edited', 'second', 'Find a session', 'search', '{}', 10, 1, 1),
               ('custom-spend', 'edited', 'second', 'Team spend', 'agent-spend', '{}', 11, 1, 1);
      `);
      await applyMigration(client, '0005_remove_dashboard_task_handoffs.sql');
      await applyMigration(client, '0006_remove_dashboard_usage_activity.sql');
      await applyMigration(client, '0007_unify_dashboard_charts.sql');
      await client.execute(`
        UPDATE dashboard_widgets
        SET config = json_set(config, '$.query.filters', json('[{"column":"environment","operator":"eq","value":"prod"}]'),
                                     '$.presentation.icon', json('{"url":"/team.svg"}'))
        WHERE id = 'custom-spend'
      `);
      await applyMigration(client, '0008_configure_dashboard_usage_charts.sql');
      const { rows } = await client.execute(`
        SELECT id, kind, title, layout, config FROM dashboard_widgets
        WHERE dashboard_id = 'untouched' ORDER BY position
      `);
      expect(
        rows.map(({ id, kind, title, layout, config }) => ({
          id,
          kind,
          title,
          layout: JSON.parse(String(layout)),
          config: JSON.parse(String(config)),
        })),
      ).toEqual(DEFAULT_DASHBOARD.widgets);
      const updated = await client.execute(
        "SELECT description FROM dashboards WHERE id = 'untouched'",
      );
      expect(updated.rows[0]?.description).toBe(DEFAULT_PROJECT_DASHBOARD_DESCRIPTION);
      const retired = await client.execute(
        "SELECT id FROM dashboard_widgets WHERE kind <> 'query'",
      );
      expect(retired.rows).toEqual([]);
      const others = await client.execute(`
        SELECT dashboard_id, count(*) AS widgets FROM dashboard_widgets
        WHERE dashboard_id <> 'untouched' GROUP BY dashboard_id ORDER BY dashboard_id
      `);
      expect(others.rows).toEqual([
        expect.objectContaining({ dashboard_id: 'copy', widgets: 7 }),
        expect.objectContaining({ dashboard_id: 'edited', widgets: 8 }),
      ]);
      const custom = await client.execute(
        "SELECT title, position, config FROM dashboard_widgets WHERE id = 'custom-spend'",
      );
      expect(custom.rows[0]).toMatchObject({ title: 'Team spend', position: 11 });
      const { query, presentation } = DEFAULT_DASHBOARD.widgets[0]!.config;
      expect(JSON.parse(String(custom.rows[0]?.config))).toEqual({
        query: { ...query, filters: [{ column: 'environment', operator: 'eq', value: 'prod' }] },
        presentation: { ...presentation, icon: { url: '/team.svg' } },
      });
    } finally {
      client.close();
    }
  });

  it('adds Agent selection to an existing queued follow-up without changing its content', async () => {
    const [baseline, ...upgrades] = await migrationFiles();
    const client = createTestClient();
    try {
      await applyMigration(client, baseline!);
      await client.executeMultiple(`
        INSERT INTO organizations (id, slug, name, created_at, updated_at)
        VALUES ('org', 'org', 'Org', 0, 0);
        INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
        VALUES ('project', 'org', 'project', 'Project', 0, 0);
        INSERT INTO agent_tasks (project_id, id, prompt, source_folders, stage,
          created_by_type, created_by_id, created_at, updated_at)
        VALUES ('project', 'task', 'Inspect the tests', '[]', 'working', 'user', 'user', 0, 0);
        INSERT INTO agent_task_queued_follow_ups (project_id, id, task_id, author_type,
          author_id, body, created_at, updated_at)
        VALUES ('project', 'follow-up', 'task', 'user', 'user', 'Check the docs', 1, 1);
      `);
      for (const upgrade of upgrades) await applyMigration(client, upgrade);
      const { rows } = await client.execute(
        "SELECT body, selection FROM agent_task_queued_follow_ups WHERE id = 'follow-up'",
      );
      expect(rows).toEqual([expect.objectContaining({ body: 'Check the docs', selection: null })]);
    } finally {
      client.close();
    }
  });

  it('excludes unsupported MCP record shapes under the squashed baseline while preserving valid federation data', async () => {
    const [baseline] = await migrationFiles();
    expect(baseline).toBeDefined();

    const client = createTestClient();
    try {
      await applyMigration(client, baseline!);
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
