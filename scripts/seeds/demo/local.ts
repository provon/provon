import fs from 'node:fs';
import path from 'node:path';

import { isTraceSummaryMaterializer } from '@provon/observability/trace-summary/materialization';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { createOrganizationId, createProjectId } from '@provon/tenancy/uuidv7-workspace-id';
import { createMetaDb, metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import {
  createMeteringDb,
  meteringSchema,
  type MeteringDb,
} from '@provon/metering-store/db/metering-db';
import { createDuckDBExecutor } from '../../../services/node-server/src/platform/duckdb/query-executor.js';
import { ensureDuckDBTelemetrySchema } from '../../../services/node-server/src/platform/duckdb/schema.js';
import { createDuckDBLogStore } from '@provon/telemetry-store/logs/log-store';
import { createDuckDBMetricStore } from '@provon/telemetry-store/metrics/metric-store';
import { createDuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import { duckDbTelemetrySqlDialect } from '@provon/telemetry-store/sql/dialect';
import { DEFAULT_TRACE_SUMMARIES_TABLE } from '@provon/telemetry-store/schema/table-names';
import { resolveTenantTelemetryDbConfig } from '@provon/telemetry-store/tenant/tenant-telemetry';
import { configureSqliteConnection } from '../../../services/node-server/src/platform/libsql/connection-options.js';
import { repositoryRoot } from '../../tooling/repository.js';
import {
  createClientForTarget,
  ensureFileDatabaseDirectories,
  getSeedDatabaseTargets,
  getDuckDBConfig,
  resolveSeedCredentialSecretKey,
  seedAnchorMs,
  type SeedDatabaseTargets,
} from './env.js';
import { seedPlaygroundData } from './playground.js';
import { seedTasks } from './tasks.js';
import { AUXILIARY_SEED_FORWARD_WINDOW_HOURS, HOUR_MS, type SeedDemoResult } from './seed-data.js';
import { seedCheckRules } from './check-rules.js';
import { seedGuardrailRules } from './guardrail-rules.js';
import {
  seedDemoMemberships,
  seedDemoUsers,
  seedDemoApiKey,
  seedEngineeringProject,
  seedTestAccount,
  seedWorkspace,
} from './meta.js';
import { seedEvaluationData } from './evaluations.js';
import { seedGatewayUsageLimits } from './gateway-usage-limits.js';
import { seedGatewayProviderKeys } from './provider-keys.js';
import { seedModelPricing } from './model-pricing.js';
import { seedMcpData } from './mcp.js';
import { seedFindings } from './findings.js';
import { seedProjectCapabilities } from './project-capabilities.js';
import { buildEngineeringAIUsageReport, buildDemoReports } from './telemetry.js';
import { applyDemoDatabaseMigrations } from './database-migrations.js';

export interface SeedDemoOptions {
  organizationId?: string;
  projectId?: string;
  engineeringProjectId?: string;
}

/**
 * Builds the demo workspace in the configured local databases. This is the
 * single data definition shared by the local and online targets: the online
 * seed stages these same databases and projects the metadata into remote D1.
 */
export async function seedDemoData(
  databases = getSeedDatabaseTargets(),
  options: SeedDemoOptions = {},
): Promise<SeedDemoResult> {
  assertDistinctDatabaseTargets(databases);
  await ensureFileDatabaseDirectories(databases);
  const metaClient = createClientForTarget(databases.meta);
  const meteringClient = createClientForTarget(databases.metering);
  let duckdbExecutor: ReturnType<typeof createDuckDBExecutor> | undefined;

  try {
    await Promise.all([
      configureSqliteConnection(metaClient as unknown as SqlExecutor),
      configureSqliteConnection(meteringClient as unknown as SqlExecutor),
    ]);
    await applyDemoDatabaseMigrations(metaClient, meteringClient);
    const metaDb = createMetaDb(metaClient);
    const meteringDb = createMeteringDb(meteringClient);
    const organizationId = options.organizationId ?? createOrganizationId();
    const projectId = options.projectId ?? createProjectId();
    const engineeringProjectId = options.engineeringProjectId ?? createProjectId();

    const duckdb = await resolveTenantTelemetryDbConfig(getDuckDBConfig(), organizationId);
    console.log(`Using telemetry seed database ${describeTelemetryDb(duckdb)}...`);
    duckdbExecutor = createDuckDBExecutor({ localPath: duckdb.localPath });
    await ensureDuckDBTelemetrySchema(duckdbExecutor);
    const traceStore = createDuckDBTraceStore({
      executor: duckdbExecutor,
      table: duckdb.spansTable,
    });
    const logStore = createDuckDBLogStore({
      executor: duckdbExecutor,
      logsTable: duckdb.logsTable,
    });
    const metricStore = createDuckDBMetricStore({
      executor: duckdbExecutor,
      metricsTable: duckdb.metricsTable,
    });
    await assertEmptySeedTarget(metaDb, meteringDb, {
      executor: duckdbExecutor,
      telemetryTables: [
        duckdb.spansTable,
        duckdb.logsTable,
        duckdb.metricsTable,
        DEFAULT_TRACE_SUMMARIES_TABLE,
      ],
    });

    await seedWorkspace(metaDb, organizationId, projectId);
    await seedEngineeringProject(metaDb, organizationId, engineeringProjectId);
    const checkRules = await seedCheckRules(metaDb, projectId);
    const guardrailRules = await seedGuardrailRules(metaDb, projectId);
    const testAccount = await seedTestAccount(metaDb, organizationId, [
      projectId,
      engineeringProjectId,
    ]);
    await seedDemoUsers(metaDb);
    await seedDemoMemberships(metaDb, organizationId, [projectId, engineeringProjectId]);
    const apiKey = await seedDemoApiKey(metaDb, organizationId, projectId);
    const credentialSecretKey = await resolveSeedCredentialSecretKey();

    const seedNowMs = seedAnchorMs();
    const auxiliaryAnchorMs = seedNowMs - AUXILIARY_SEED_FORWARD_WINDOW_HOURS * HOUR_MS;
    console.log(`Using seed reference time ${new Date(seedNowMs).toISOString()} (${seedNowMs})...`);
    console.log('Seeding tasks...');
    const seededTasks = await seedTasks(metaDb, projectId, seedNowMs);
    const tasks = seededTasks.result;
    const reports = buildDemoReports(seedNowMs);
    const engineeringReports = [buildEngineeringAIUsageReport(seedNowMs)];
    const allSpans = [...reports.flatMap((report) => report.spans), ...seededTasks.spans];
    const allLogs = reports.flatMap((report) => report.logs);
    const allMetrics = reports.flatMap((report) => report.metrics);
    const engineeringSpans = engineeringReports.flatMap((report) => report.spans);
    const engineeringLogs = engineeringReports.flatMap((report) => report.logs);
    const engineeringMetrics = engineeringReports.flatMap((report) => report.metrics);

    console.log(
      `Appending ${allSpans.length} Work Agent spans across ${reports.length} reports and ${engineeringSpans.length} Engineering AI Usage spans...`,
    );
    await traceStore.appendSpans(projectId, allSpans.map(prepareNormalizedTelemetrySpanForWrite));
    await traceStore.appendSpans(
      engineeringProjectId,
      engineeringSpans.map(prepareNormalizedTelemetrySpanForWrite),
    );
    if (!isTraceSummaryMaterializer(traceStore)) {
      throw new Error('Seed trace store does not support telemetry summary refresh.');
    }
    const traceIds = [...new Set(allSpans.map((span) => span.trace_id))];
    const engineeringTraceIds = [...new Set(engineeringSpans.map((span) => span.trace_id))];
    console.log(
      `Refreshing telemetry summaries for ${traceIds.length} Work Agent traces and ${engineeringTraceIds.length} engineering traces...`,
    );
    await traceStore.materializeSummariesForTraceIds(projectId, traceIds);
    await traceStore.materializeSummariesForTraceIds(engineeringProjectId, engineeringTraceIds);
    console.log(`Appending ${allLogs.length + engineeringLogs.length} logs...`);
    await logStore.appendLogs(projectId, allLogs);
    await logStore.appendLogs(engineeringProjectId, engineeringLogs);
    console.log(`Appending ${allMetrics.length + engineeringMetrics.length} metrics...`);
    await metricStore.appendMetrics(projectId, allMetrics);
    await metricStore.appendMetrics(engineeringProjectId, engineeringMetrics);
    console.log('Seeding evaluation data...');
    const evaluation = await seedEvaluationData(logStore, reports, projectId).catch((e) => {
      console.error('Failed seeding workflow evaluation data!', e);
      throw e;
    });
    console.log('Seeding project capabilities...');
    const capabilities = await seedProjectCapabilities(
      metaDb,
      projectId,
      auxiliaryAnchorMs,
      credentialSecretKey,
    );
    console.log('Seeding gateway usage control policies...');
    const gatewayUsageLimits = await seedGatewayUsageLimits(
      metaDb,
      organizationId,
      projectId,
      auxiliaryAnchorMs,
    );
    console.log('Seeding findings...');
    const findings = await seedFindings(metaDb, projectId, reports);
    console.log('Seeding model pricing overrides...');
    const modelPricing = await seedModelPricing(
      metaDb,
      organizationId,
      projectId,
      auxiliaryAnchorMs,
    );
    console.log('Seeding gateway provider keys...');
    const gatewayProviderKeys = await seedGatewayProviderKeys(
      metaDb,
      organizationId,
      projectId,
      auxiliaryAnchorMs,
      credentialSecretKey,
    );
    console.log('Seeding MCP servers, credentials, tools, and access policies...');
    const mcp = await seedMcpData(
      metaDb,
      organizationId,
      projectId,
      auxiliaryAnchorMs,
      credentialSecretKey,
    );
    console.log('Seeding playgrounds...');
    const playground = await seedPlaygroundData({
      db: metaDb,
      projectId,
      anchorMs: seedNowMs,
    });
    return {
      metaDb: databases.meta.url,
      meteringDb: databases.metering.url,
      telemetryDb: describeTelemetryDb(duckdb),
      orgId: organizationId,
      projectId,
      engineeringProjectId,
      testAccount,
      apiKey,
      reports: reports.length + engineeringReports.length,
      runs: [...reports, ...engineeringReports].reduce(
        (total, report) => total + report.report.runs.length,
        0,
      ),
      spans: allSpans.length + engineeringSpans.length,
      logs: allLogs.length + engineeringLogs.length,
      metrics: allMetrics.length + engineeringMetrics.length,
      evaluation,
      capabilities,
      gatewayUsageLimits,
      findings,
      checkRules,
      guardrailRules,
      modelPricing,
      gatewayProviderKeys,
      mcp,
      playground,
      tasks,
    };
  } finally {
    await duckdbExecutor?.close();
    metaClient.close();
    meteringClient.close();
  }
}

/**
 * Removes the local demo database files before a `--reset` seed. Only file
 * targets are touched; remote libSQL URLs are left to the online target, whose
 * reset is scoped to the guarded demo D1 database.
 */
export function resetLocalDemoDatabases(): string[] {
  const targets = getSeedDatabaseTargets();
  const duckdb = getDuckDBConfig();
  const removed = new Set<string>();
  for (const target of [targets.meta, targets.metering]) {
    const file = localDatabasePath(target.url);
    if (!file) continue;
    for (const candidate of [file, `${file}-wal`, `${file}-shm`]) {
      if (!fs.existsSync(candidate)) continue;
      fs.rmSync(candidate, { force: true });
      removed.add(candidate);
    }
  }
  if (duckdb.localPath && duckdb.localPath !== ':memory:') {
    const file = path.resolve(repositoryRoot, duckdb.localPath);
    const directory = path.dirname(file);
    if (fs.existsSync(directory)) {
      const base = path.basename(file);
      const extension = path.extname(base);
      const stem = extension ? base.slice(0, -extension.length) : base;
      for (const entry of fs.readdirSync(directory)) {
        const isBase = entry === base || entry === `${base}.wal`;
        const isTenantDatabase = extension !== '' && entry.startsWith(`${stem}_`);
        if (!isBase && !isTenantDatabase) continue;
        const candidate = path.join(directory, entry);
        if (!fs.statSync(candidate).isFile()) continue;
        fs.rmSync(candidate, { force: true });
        removed.add(candidate);
      }
    }
  }
  return [...removed].sort();
}

function localDatabasePath(url: string): string | undefined {
  if (url.startsWith('libsql://') || url.startsWith('http://') || url.startsWith('https://')) {
    return undefined;
  }
  let filePath: string;
  if (url.startsWith('libsql:')) filePath = url.slice('libsql:'.length);
  else if (url.startsWith('file:')) filePath = url.slice('file:'.length);
  else return undefined;
  if (filePath.startsWith('file:')) filePath = filePath.slice('file:'.length);
  if (filePath.startsWith('//')) return undefined;
  return path.resolve(repositoryRoot, filePath);
}

async function assertEmptySeedTarget(
  metaDb: MetaDb,
  meteringDb: MeteringDb,
  input: {
    executor: ReturnType<typeof createDuckDBExecutor>;
    telemetryTables: readonly string[];
  },
): Promise<void> {
  const metaRows = (
    await Promise.all([
      metaDb.select({ id: metaSchema.organizations.id }).from(metaSchema.organizations),
      metaDb.select({ id: metaSchema.projects.id }).from(metaSchema.projects),
      metaDb.select({ id: metaSchema.users.id }).from(metaSchema.users),
      metaDb.select({ id: metaSchema.apiKeys.id }).from(metaSchema.apiKeys),
    ])
  ).reduce((total, rows) => total + rows.length, 0);
  const productRows = (
    await Promise.all([
      metaDb.select({ id: metaSchema.findings.id }).from(metaSchema.findings),
      metaDb.select({ id: metaSchema.mcpServers.id }).from(metaSchema.mcpServers),
      metaDb.select({ id: metaSchema.mcpTools.id }).from(metaSchema.mcpTools),
    ])
  ).reduce((total, rows) => total + rows.length, 0);
  const meteringTables = [
    meteringSchema.usageFactDaily,
    meteringSchema.usageFactPeriod,
    meteringSchema.usageFactReceipts,
  ];
  const meteringRows = (
    await Promise.all(
      meteringTables.map((table) =>
        meteringDb.select({ organizationId: table.organizationId }).from(table),
      ),
    )
  ).reduce((total, rows) => total + rows.length, 0);
  const telemetryCounts = await Promise.all(
    [...new Set(input.telemetryTables)].map(async (table) => {
      const { rows } = await input.executor.execute<{ row_count: number | string | bigint }>({
        sql: `SELECT count(*) AS row_count FROM ${duckDbTelemetrySqlDialect.identifierName(table)}`,
        params: [],
      });
      return Number(rows[0]?.row_count ?? 0);
    }),
  );
  const telemetryRows = telemetryCounts.reduce((total, count) => total + count, 0);
  if (metaRows === 0 && productRows === 0 && meteringRows === 0 && telemetryRows === 0) return;

  throw new Error(
    `Demo seed requires empty databases; found ${metaRows} metadata rows, ${productRows} product rows, ${meteringRows} metering rows, and ${telemetryRows} telemetry rows. Reset the target databases before seeding.`,
  );
}

function assertDistinctDatabaseTargets(databases: SeedDatabaseTargets): void {
  const urls = [databases.meta.url, databases.metering.url];
  if (new Set(urls).size !== urls.length) {
    throw new Error('Metadata and metering seed databases must use distinct URLs.');
  }
}

function describeTelemetryDb(duckdb: ReturnType<typeof getDuckDBConfig>): string {
  return `duckdb:${duckdb.localPath}`;
}
