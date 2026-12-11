import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import { ENABLED_OTLP_SIGNALS, type IngestSignal } from '@provon/observability/ingest/queue';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import type { TelemetryUsageQueryService } from '@provon/telemetry-store/usage/telemetry-usage';
import type {
  CompiledSqlQuery,
  TelemetryQueryExecutionOptions,
  TelemetryQueryExecutor,
} from '@provon/telemetry-store/sql/query-executor';
import type { TelemetryWarehouseExecutor } from '@provon/telemetry-store/warehouse';
import { createDuckDBConversationEvidenceQueryService } from '@provon/telemetry-store/queries/conversation-evidence-query-service';
import { createDuckDBAnalysisRunQueryService } from '@provon/telemetry-store/queries/analysis-run-query-service';
import {
  createDuckDBTelemetryDashboardQueryService,
  DEFAULT_MAX_CONCURRENT_WIDGETS,
} from '@provon/telemetry-store/queries/dashboards/dashboard-query-service';
import { createDuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { createWorkerTelemetryUsageQueryService } from './query/usage-query-factory.js';
import {
  telemetryOrgTables,
  type TelemetryOrgTableNames,
} from '@provon/telemetry-store/schema/org-tables';
import { basinSqlTelemetrySqlDialect } from '@provon/telemetry-store/sql/dialect';
import {
  createWorkerBasinSqlExecutor,
  isBasinSqlMissingTableError,
} from './query/basin-sql-executor.js';
import { createAppendOnlyTelemetryStores } from '@provon/telemetry-store/append-only/stores';
import {
  createWorkerTelemetryWarehouseExecutor,
  type WorkerTelemetryWarehouseExecutorBindings,
} from './warehouse/executor.js';
import { telemetryMutationTrackingExecutorOptions } from './retention/mutation-tracking.js';
import {
  DEFAULT_WORKER_TELEMETRY_QUERY_SOURCE,
  type BasinSqlTelemetryConfig,
  type WorkerTelemetryPayloadRetentionMode,
  type WorkerTelemetryQuerySource,
} from '../config/worker-config.js';

const WORKER_BASIN_CATALOG_SUMMARY_TABLE_SHAPE = 'append-only' as const;

export interface WorkerObservabilityServices {
  readonly traceStore: ReturnType<typeof createAppendOnlyTelemetryStores>['traceStore'];
  readonly logStore: ReturnType<typeof createAppendOnlyTelemetryStores>['logStore'];
  readonly metricStore: ReturnType<typeof createAppendOnlyTelemetryStores>['metricStore'];
  readonly summaryQueryService: TelemetrySummaryQueryService & GuardrailQueryService;
  readonly dashboardQueryService: DashboardQueryService;
  readonly telemetryUsageQueryService: TelemetryUsageQueryService;
  readonly conversationEvidenceQueryService: ConversationEvidenceQueryService;
  readonly analysisRunHistory: ReturnType<typeof createDuckDBAnalysisRunQueryService>;
}

export interface WorkerObservabilityBindings extends WorkerTelemetryWarehouseExecutorBindings {
  readonly PROVON_TELEMETRY_QUERY_SOURCE?: WorkerTelemetryQuerySource | '';
  readonly PROVON_TELEMETRY_PAYLOAD_RETENTION?: WorkerTelemetryPayloadRetentionMode | '';
  readonly PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE?: string;
}

export function createWorkerObservabilityServices(
  telemetryBackend: BasinSqlTelemetryConfig,
  env: WorkerObservabilityBindings,
  options: {
    readonly metaDb?: MetaDb;
    readonly projectOrganizations: ProjectOrganizationResolver;
    readonly readExecutor?: TelemetryQueryExecutor;
    readonly writeExecutor?: TelemetryWarehouseExecutor;
  },
): WorkerObservabilityServices {
  const readExecutor = options.readExecutor ?? createWorkerBasinSqlExecutor(telemetryBackend);
  const writeExecutor =
    options.writeExecutor ??
    createWorkerTelemetryWarehouseExecutor(
      env,
      options.metaDb ? telemetryMutationTrackingExecutorOptions(options.metaDb) : undefined,
    );
  if (!writeExecutor) {
    throw new Error('Missing required binding: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR');
  }

  const telemetryQuerySource = workerTelemetryQuerySource(env);
  const tableNames = workerTelemetryOrgTableNames(telemetryBackend, env);
  // Signal tables are created on first append, so a project that has never
  // written logs or metrics has no Iceberg table for that signal yet. Reads
  // over an uninitialized signal are empty results, not server errors; the
  // append-only stores resolve org-scoped tables internally, so the host
  // normalizes by table family here.
  const stores = createAppendOnlyTelemetryStores({
    readExecutor: missingSourceTablesAsEmptyExecutor(
      readExecutor,
      [
        tableNames.spansTable,
        tableNames.logsTable,
        tableNames.metricsTable,
        tableNames.traceSummariesTable,
      ].filter((table): table is string => typeof table === 'string' && table.length > 0),
    ),
    writeExecutor,
    tables: tableNames,
    payloadRetentionPolicy: workerTelemetryPayloadRetentionPolicy(env),
    projectOrganizations: options.projectOrganizations,
  });

  return {
    traceStore: stores.traceStore,
    logStore: stores.logStore,
    metricStore: stores.metricStore,
    summaryQueryService: orgScopedSummaryQueryService({
      projectOrganizations: options.projectOrganizations,
      readExecutor,
      tableNames,
      telemetryQuerySource,
    }),
    dashboardQueryService: orgScopedDashboardQueryService({
      projectOrganizations: options.projectOrganizations,
      readExecutor,
      tableNames,
      telemetryQuerySource,
    }),
    telemetryUsageQueryService: createWorkerTelemetryUsageQueryService(readExecutor, tableNames),
    conversationEvidenceQueryService: orgScopedConversationEvidenceQueryService({
      projectOrganizations: options.projectOrganizations,
      readExecutor,
      tableNames,
      telemetryQuerySource,
    }),
    analysisRunHistory: orgScopedAnalysisRunHistory({
      projectOrganizations: options.projectOrganizations,
      readExecutor,
      tableNames,
    }),
  };
}

export function workerBasinCatalogTelemetryTables(
  organizationId: string,
  input: TelemetryOrgTableNames = {},
) {
  return telemetryOrgTables(organizationId, input);
}

export function workerEnabledOtlpSignals(env: WorkerObservabilityBindings): IngestSignal[] {
  return hasTelemetryWarehouseExecutor(env) ? [...ENABLED_OTLP_SIGNALS] : [];
}

export function workerTraceSummaryMaterializationEnabled(
  env: WorkerObservabilityBindings,
): boolean {
  return workerTelemetryQuerySource(env) === 'summaries' && hasTelemetryWarehouseExecutor(env);
}

function workerTelemetryPayloadRetentionPolicy(
  env: WorkerObservabilityBindings,
): 'all' | 'projected-only' {
  const value = env.PROVON_TELEMETRY_PAYLOAD_RETENTION;
  if (value === undefined || value === null || value === '') return 'all';
  if (value === 'all' || value === 'projected-only') return value;
  throw new Error(`Invalid PROVON_TELEMETRY_PAYLOAD_RETENTION: expected "all" or "projected-only"`);
}

function workerTelemetryOrgTableNames(
  telemetryBackend: BasinSqlTelemetryConfig,
  env: WorkerObservabilityBindings,
): TelemetryOrgTableNames {
  return {
    spansTable: telemetryBackend.spansTable,
    logsTable: telemetryBackend.logsTable,
    metricsTable: telemetryBackend.metricsTable,
    traceSummariesTable: stringBinding(env.PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE),
  };
}

function orgScopedSummaryQueryService(opts: {
  readExecutor: Parameters<typeof createDuckDBTelemetrySummaryQueryService>[0]['executor'];
  tableNames: TelemetryOrgTableNames;
  telemetryQuerySource: WorkerTelemetryQuerySource;
  projectOrganizations: ProjectOrganizationResolver;
}): TelemetrySummaryQueryService & GuardrailQueryService {
  const service = async (
    projectId: string,
  ): Promise<TelemetrySummaryQueryService & GuardrailQueryService> => {
    const organizationId = await opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, opts.tableNames);
    return createDuckDBTelemetrySummaryQueryService({
      executor: missingSourceTableAsEmptyExecutor(
        opts.readExecutor,
        telemetrySourceTable(tables, opts.telemetryQuerySource),
      ),
      querySource: opts.telemetryQuerySource,
      sqlDialect: basinSqlTelemetrySqlDialect,
      summaryTableShape: WORKER_BASIN_CATALOG_SUMMARY_TABLE_SHAPE,
      spansTable: tables.spansTable,
      traceSummariesTable: tables.traceSummariesTable,
    });
  };
  return {
    getGuardrailStats: async (projectId, query) =>
      (await service(projectId)).getGuardrailStats(projectId, query),
    getTraceStats: async (projectId, query) =>
      (await service(projectId)).getTraceStats(projectId, query),
    listTraces: async (projectId, query) => (await service(projectId)).listTraces(projectId, query),
    listConversations: async (projectId, query) =>
      (await service(projectId)).listConversations(projectId, query),
    listUsers: async (projectId, query) => (await service(projectId)).listUsers(projectId, query),
  };
}

function orgScopedDashboardQueryService(opts: {
  readExecutor: Parameters<typeof createDuckDBTelemetryDashboardQueryService>[0]['executor'];
  tableNames: TelemetryOrgTableNames;
  telemetryQuerySource: WorkerTelemetryQuerySource;
  projectOrganizations: ProjectOrganizationResolver;
}): DashboardQueryService {
  const service = async (projectId: string): Promise<DashboardQueryService> => {
    const organizationId = await opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, opts.tableNames);
    return createDuckDBTelemetryDashboardQueryService({
      executor: missingSourceTableAsEmptyExecutor(
        opts.readExecutor,
        telemetrySourceTable(tables, opts.telemetryQuerySource),
      ),
      readModel: opts.telemetryQuerySource,
      sqlDialect: basinSqlTelemetrySqlDialect,
      summaryTableShape: WORKER_BASIN_CATALOG_SUMMARY_TABLE_SHAPE,
      spansTable: tables.spansTable,
      traceSummariesTable: tables.traceSummariesTable,
      maxConcurrentWidgets: DEFAULT_MAX_CONCURRENT_WIDGETS,
    });
  };
  return {
    // The router that splits widgets between the spans and findings services
    // reports this capacity to the dashboard stream; without it the stream
    // assumes 3 and under-reports the parallelism the spans service actually uses.
    maxConcurrentWidgets: DEFAULT_MAX_CONCURRENT_WIDGETS,
    executeWidgetsWithPriorRange: async (projectId, widgets, startMs, endMs, options) =>
      (await service(projectId)).executeWidgetsWithPriorRange(
        projectId,
        widgets,
        startMs,
        endMs,
        options,
      ),
  };
}

function orgScopedConversationEvidenceQueryService(opts: {
  readExecutor: Parameters<typeof createDuckDBConversationEvidenceQueryService>[0]['executor'];
  tableNames: TelemetryOrgTableNames;
  telemetryQuerySource: WorkerTelemetryQuerySource;
  projectOrganizations: ProjectOrganizationResolver;
}): ConversationEvidenceQueryService {
  const service = async (projectId: string): Promise<ConversationEvidenceQueryService> => {
    const organizationId = await opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, opts.tableNames);
    // Trajectory detail always reads spans; activity aggregates read the
    // materialized trace summaries when the deployment queries that source.
    const missingTables = [tables.spansTable];
    if (opts.telemetryQuerySource === 'summaries') missingTables.push(tables.traceSummariesTable);
    return createDuckDBConversationEvidenceQueryService({
      executor: missingSourceTablesAsEmptyExecutor(opts.readExecutor, missingTables),
      tableShape: WORKER_BASIN_CATALOG_SUMMARY_TABLE_SHAPE,
      table: tables.spansTable,
      ...(opts.telemetryQuerySource === 'summaries'
        ? { traceSummariesTable: tables.traceSummariesTable }
        : {}),
      sqlDialect: basinSqlTelemetrySqlDialect,
    });
  };
  return {
    conversationRefsForTraces: async (projectId, traceIds) =>
      (await service(projectId)).conversationRefsForTraces(projectId, traceIds),
    listConversationActivities: async (projectId, window, options) =>
      (await service(projectId)).listConversationActivities(projectId, window, options),
    conversationActivity: async (projectId, conversationId) =>
      (await service(projectId)).conversationActivity(projectId, conversationId),
    conversationTrajectoryEvidence: async (projectId, window) =>
      (await service(projectId)).conversationTrajectoryEvidence(projectId, window),
  };
}

function orgScopedAnalysisRunHistory(opts: {
  readExecutor: Parameters<typeof createDuckDBAnalysisRunQueryService>[0]['executor'];
  tableNames: TelemetryOrgTableNames;
  projectOrganizations: ProjectOrganizationResolver;
}): ReturnType<typeof createDuckDBAnalysisRunQueryService> {
  const service = async (projectId: string) => {
    const organizationId = await opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, opts.tableNames);
    return createDuckDBAnalysisRunQueryService({
      executor: missingSourceTableAsEmptyExecutor(opts.readExecutor, tables.spansTable),
      tableShape: WORKER_BASIN_CATALOG_SUMMARY_TABLE_SHAPE,
      table: tables.spansTable,
      sqlDialect: basinSqlTelemetrySqlDialect,
    });
  };
  return {
    listAnalysisRuns: async (projectId, options) =>
      (await service(projectId)).listAnalysisRuns(projectId, options),
  };
}

function hasTelemetryWarehouseExecutor(env: WorkerObservabilityBindings): boolean {
  const value = env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR;
  return Boolean(
    value && typeof value === 'object' && 'fetch' in value && typeof value.fetch === 'function',
  );
}

function stringBinding(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function workerTelemetryQuerySource(env: WorkerObservabilityBindings): WorkerTelemetryQuerySource {
  const value = env.PROVON_TELEMETRY_QUERY_SOURCE;
  if (value === undefined || value === null || value === '') {
    return DEFAULT_WORKER_TELEMETRY_QUERY_SOURCE;
  }
  if (value === 'append-only-spans' || value === 'summaries') return value;
  throw new Error(
    `Invalid PROVON_TELEMETRY_QUERY_SOURCE: expected "append-only-spans" or "summaries"`,
  );
}

function telemetrySourceTable(
  tables: ReturnType<typeof telemetryOrgTables>,
  querySource: WorkerTelemetryQuerySource,
): string {
  return querySource === 'summaries' ? tables.traceSummariesTable : tables.spansTable;
}

export function missingSourceTableAsEmptyExecutor(
  executor: TelemetryQueryExecutor,
  sourceTable: string,
): TelemetryQueryExecutor {
  return missingSourceTablesAsEmptyExecutor(executor, [sourceTable]);
}

export function missingSourceTablesAsEmptyExecutor(
  executor: TelemetryQueryExecutor,
  sourceTables: readonly string[],
): TelemetryQueryExecutor {
  return {
    async execute<T = Record<string, unknown>>(
      query: CompiledSqlQuery,
      options?: TelemetryQueryExecutionOptions,
    ) {
      try {
        return await executor.execute<T>(query, options);
      } catch (error) {
        if (!sourceTables.some((sourceTable) => isBasinSqlMissingTableError(error, sourceTable))) {
          throw error;
        }
        return { rows: [] };
      }
    },
  };
}
