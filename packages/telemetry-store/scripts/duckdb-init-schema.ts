import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TelemetryDbConfig } from '../src/config.js';
import { createDuckDBExecutor } from '../../../services/node-server/src/platform/duckdb/query-executor.js';
import { loadServerConfig } from '../../../services/node-server/src/config/environment.js';
import { resolveTenantTelemetryDbConfig } from '@provon/telemetry-store/tenant/tenant-telemetry';

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, '..');
const repoRoot = resolve(packageRoot, '../..');
const schemaPath = resolve(packageRoot, 'duckdb/migrations/0001_init_telemetry.sql');

function loadEnvLocal() {
  const envFile = resolve(repoRoot, '.env.local');
  if (!existsSync(envFile)) return;

  const contents = readFileSync(envFile, 'utf8');
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    let unquoted =
      value.length >= 2 &&
      (value.startsWith('"') || value.startsWith("'")) &&
      value.endsWith(value[0])
        ? value.slice(1, -1)
        : value;

    if (key === 'PROVON_META_DB_URL' && unquoted.startsWith('libsql:')) {
      const p = unquoted.slice('libsql:'.length);
      if (p && !isAbsolute(p) && !p.includes('://')) {
        unquoted = `libsql:${resolve(repoRoot, p)}`;
      }
    } else if (key === 'PROVON_TELEMETRY_DB_URL' && unquoted.startsWith('duckdb:')) {
      const p = unquoted.slice('duckdb:'.length);
      if (p && !isAbsolute(p) && !p.includes('://')) {
        unquoted = `duckdb:${resolve(repoRoot, p)}`;
      }
    } else if (key === 'PROVON_BLOBS_DIR' && unquoted && !isAbsolute(unquoted)) {
      unquoted = resolve(repoRoot, unquoted);
    }

    if (process.env[key] === undefined) process.env[key] = unquoted;
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  const duckdb = loadServerConfig(process.env).telemetryBackend;

  for (const config of await telemetrySchemaTargets(duckdb, process.env)) {
    const client = createDuckDBExecutor({
      localPath: resolveLocalPath(config.localPath),
    });

    try {
      const sqlText = await readFile(schemaPath, 'utf8');
      for (const statement of splitSqlStatements(sqlText)) {
        await client.execute({ sql: statement, params: [] });
      }
      console.info(`[duckdb] telemetry schema is up to date for ${telemetryTargetLabel(config)}`);
    } finally {
      await client.close();
    }
  }
}

async function telemetrySchemaTargets(
  baseConfig: TelemetryDbConfig,
  env: Record<string, unknown>,
): Promise<TelemetryDbConfig[]> {
  const organizationIds = telemetryTenantOrganizationIds(env);
  if (organizationIds.length === 0) return [baseConfig];

  return [
    baseConfig,
    ...(await Promise.all(
      organizationIds.map((organizationId) =>
        resolveTenantTelemetryDbConfig(baseConfig, organizationId),
      ),
    )),
  ];
}

function telemetryTenantOrganizationIds(env: Record<string, unknown>): string[] {
  const rawMode = optionalConfigString(env, 'PROVON_TELEMETRY_TENANT_ISOLATION');
  // 'shared' is the deployment enum value meaning multi-tenant mode: all
  // organizations share one dataset, so no per-organization schema targets exist.
  if (rawMode === 'shared') return [];
  if (rawMode && rawMode !== 'organization' && rawMode !== 'org') return [];

  const configuredIds = optionalConfigString(env, 'PROVON_TELEMETRY_INIT_ORGANIZATION_IDS')
    ?.split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return configuredIds && configuredIds.length > 0 ? [...new Set(configuredIds)] : [];
}

function telemetryTargetLabel(config: TelemetryDbConfig): string {
  return config.localPath;
}

function optionalConfigString(source: Record<string, unknown>, name: string): string | undefined {
  const value = source[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveLocalPath(path: string): string {
  if (
    path === ':memory:' ||
    path.startsWith('file:') ||
    path.startsWith('duckdb:') ||
    isAbsolute(path)
  )
    return path;
  return resolve(repoRoot, path);
}

function splitSqlStatements(sqlText: string): string[] {
  return sqlText
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

await main();
