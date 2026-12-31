import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { createClient } from '@libsql/client';

import { DEMO_META_DATABASE } from './release-target.js';

/**
 * Projection of the locally generated demo metadata into the remote demo D1
 * database. The local seed remains the single source of truth: this module only
 * dumps the staged SQLite file to SQL, applies it to the guarded demo database,
 * and reads back row counts.
 */

/**
 * Insert order follows the demo metadata foreign-key graph. Tables that are not
 * listed (for example `ingest_admission_state`) are appended afterwards because
 * the seed never writes them; they still need a reset so stale runtime rows do
 * not survive a reseed.
 */
export const SEED_TABLE_INSERT_ORDER = [
  'organizations',
  'users',
  'auth_password_credentials',
  'auth_accounts',
  'auth_email_tokens',
  'projects',
  'organization_telemetry_retention_states',
  'organization_memberships',
  'project_memberships',
  'organization_invitations',
  'user_access_grants',
  'user_authorization_codes',
  'api_keys',
  'gateway_provider_keys',
  'gateway_provider_credentials',
  'gateway_provider_key_model_bindings',
  'gateway_usage_policies',
  'model_pricing_definitions',
  'model_pricing_tiers',
  'model_pricing_prices',
  'mcp_servers',
  'mcp_server_credentials',
  'mcp_credential_audit_events',
  'mcp_tools',
  'mcp_access_policies',
  'mcp_revisions',
  'dashboards',
  'dashboard_widgets',
  'project_gateway_settings',
  'project_mcp_gateway_settings',
  'project_integrations',
  'rules',
  'rule_family_settings',
  'memories',
  'task_runners',
  'agent_tasks',
  'agent_task_runs',
  'agent_task_comments',
  'agent_task_messages',
  'agent_task_questions',
  'questions',
  'question_answers',
  'project_task_source_folders',
  'project_inbox_notifications',
  'project_inbox_states',
  'project_inbox_activities',
  'playgrounds',
  'playground_agents',
  'agent_executions',
  'agent_execution_events',
] as const;

const INTERNAL_TABLES = new Set(['__drizzle_migrations', 'background_coordinator_leases']);

export interface DemoD1Sql {
  resetSql: string;
  insertSql: string;
  tables: number;
  rows: number;
}

export async function buildDemoD1Sql(metaDbPath: string): Promise<DemoD1Sql> {
  const client = createClient({ url: `file:${metaDbPath}` });
  try {
    const tableRows = (
      await client.execute({
        sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        args: [],
      })
    ).rows as unknown as Array<{ name: string }>;
    const present = new Set(tableRows.map((row) => row.name));
    for (const table of INTERNAL_TABLES) present.delete(table);

    const ordered = [
      ...SEED_TABLE_INSERT_ORDER.filter((table) => present.has(table)),
      ...[...present].filter(
        (table) => !(SEED_TABLE_INSERT_ORDER as readonly string[]).includes(table),
      ),
    ];

    let insertSql = '';
    let resetSql = '';
    let rowCount = 0;
    for (const table of [...ordered].reverse()) resetSql += `DELETE FROM "${table}";\n`;
    for (const table of ordered) {
      const columns = (await client.execute({ sql: `PRAGMA table_info("${table}")`, args: [] }))
        .rows as unknown as Array<{ name: string }>;
      const columnNames = columns.map((column) => column.name);
      const rows = (await client.execute({ sql: `SELECT * FROM "${table}"`, args: [] })).rows;
      if (rows.length === 0) continue;
      rowCount += rows.length;
      const quotedColumns = columnNames.map((column) => `"${column}"`).join(', ');
      for (const row of rows) {
        insertSql += `INSERT OR REPLACE INTO "${table}" (${quotedColumns}) VALUES (${columnNames
          .map((column) => sqlValue((row as Record<string, unknown>)[column]))
          .join(', ')});\n`;
      }
    }

    return { resetSql, insertSql, tables: ordered.length, rows: rowCount };
  } finally {
    client.close();
  }
}

export function resetDemoD1(root: string, resetFile: string): void {
  executeWrangler(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--yes',
    '--file',
    resetFile,
  ]);
}

export function insertDemoD1(root: string, insertFile: string): void {
  executeWrangler(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--yes',
    '--file',
    insertFile,
  ]);
}

export function remoteTableExists(root: string, table: string): boolean {
  if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new Error(`invalid table name: ${table}`);
  const rows = executeWranglerJson(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--json',
    '--command',
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${table}'`,
  ]);
  return rows.length > 0;
}

export function demoProjectExists(root: string): boolean {
  const rows = executeWranglerJson(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--json',
    '--command',
    'SELECT count(*) AS projects FROM projects',
  ]);
  return Number((rows[0] as Record<string, unknown> | undefined)?.projects ?? 0) > 0;
}

export function demoD1CountQuery(): string {
  return [
    'SELECT',
    '(SELECT count(*) FROM organizations) AS organizations,',
    '(SELECT count(*) FROM projects) AS projects,',
    '(SELECT count(*) FROM users) AS users,',
    '(SELECT count(*) FROM api_keys) AS api_keys,',
    '(SELECT count(*) FROM gateway_provider_keys) AS provider_keys,',
    '(SELECT count(*) FROM mcp_servers) AS mcp_servers,',
    '(SELECT count(*) FROM playgrounds) AS playgrounds,',
    '(SELECT count(*) FROM dashboards) AS dashboards,',
    '(SELECT count(*) FROM rules) AS rules,',
    '(SELECT count(*) FROM rule_family_settings) AS rule_family_settings,',
    '(SELECT count(*) FROM agent_tasks) AS tasks,',
    '(SELECT count(*) FROM questions) AS questions,',
    '(SELECT count(*) FROM memories) AS memories',
  ].join(' ');
}

export function verifyDemoD1Counts(root: string): {
  counts: Record<string, unknown>;
  sample: Array<Record<string, unknown>>;
} {
  const query = demoD1CountQuery();
  const counts = (executeWranglerJson(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--json',
    '--command',
    query,
  ])[0] ?? {}) as Record<string, unknown>;
  const sample = executeWranglerJson(root, [
    'd1',
    'execute',
    DEMO_META_DATABASE,
    '--remote',
    '--json',
    '--command',
    'SELECT id, slug, name, default_dashboard_id FROM projects LIMIT 5',
  ]) as Array<Record<string, unknown>>;
  return { counts, sample };
}

function executeWranglerJson(root: string, args: readonly string[]): unknown[] {
  const wrangler = path.join(root, 'node_modules/.bin/wrangler');
  const result = spawnSync(wrangler, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`D1 verification failed: ${result.stderr ?? ''}`);
  }
  const parsed = JSON.parse(result.stdout) as Array<{ results?: unknown[] }>;
  return parsed[0]?.results ?? parsed;
}

function executeWrangler(root: string, args: readonly string[]): void {
  const wrangler = path.join(root, 'node_modules/.bin/wrangler');
  const result = spawnSync(wrangler, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `wrangler ${args.join(' ')} failed with exit ${result.status ?? 'null'}\n${result.stderr ?? ''}`,
    );
  }
}

function sqlValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Cannot serialize non-finite number ${value}`);
    return String(value);
  }
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`;
  if (value instanceof ArrayBuffer) return `X'${Buffer.from(value).toString('hex')}'`;
  throw new Error(`Unsupported SQL value type: ${Object.prototype.toString.call(value)}`);
}
