import { DEFAULT_DATA_RETENTION_DELETE_MAX_FILES } from '@provon/observability/data-retention';
import type {
  DataRetentionOrganization,
  DataRetentionMaintenanceStats,
  DataRetentionResult,
  DataRetentionRowsDeleted,
} from '@provon/observability/data-retention';
import {
  DEFAULT_LOGS_TABLE,
  DEFAULT_METRICS_TABLE,
  DEFAULT_SPANS_TABLE,
  DEFAULT_TRACE_SUMMARIES_TABLE,
} from '../schema/table-names.js';
import { telemetryOrgTables } from '../schema/org-tables.js';
import type { TelemetryQueryExecutionOptions } from '../sql/query-executor.js';

export interface IcebergRetentionExecutor {
  executeRetentionDelete(
    request: IcebergRetentionDeleteRequest,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<IcebergRetentionDeleteResult>;
}

export interface IcebergRetentionDeleteRequest {
  readonly table: string;
  readonly cutoffDate: string;
  readonly maxFiles: number;
}

export interface IcebergRetentionDeleteResult {
  readonly rowsAffected: number;
  readonly maintenance?: Partial<DataRetentionMaintenanceStats>;
}

export interface IcebergDataRetentionOptions {
  readonly executor: IcebergRetentionExecutor;
  readonly spansTable?: string;
  readonly logsTable?: string;
  readonly metricsTable?: string;
  readonly traceSummariesTable?: string;
  readonly deleteMaxFiles?: number;
  readonly signal?: AbortSignal;
}

export interface CloudflareBasinCatalogRetentionOptions extends Omit<
  IcebergDataRetentionOptions,
  'spansTable' | 'logsTable' | 'metricsTable'
> {
  readonly telemetryBackend: {
    readonly spansTable: string;
    readonly logsTable: string;
    readonly metricsTable: string;
  };
}

interface IcebergRetentionTables {
  readonly spansTable: string;
  readonly logsTable: string;
  readonly metricsTable: string;
  readonly traceSummariesTable: string;
}

interface IcebergRetentionDeleteConfig {
  readonly maxFiles: number;
}

export async function runCloudflareBasinCatalogOrganizationDataRetention(
  organizations: readonly DataRetentionOrganization[],
  opts: CloudflareBasinCatalogRetentionOptions,
): Promise<DataRetentionResult> {
  return runIcebergOrganizationDataRetention(organizations, {
    ...opts,
    spansTable: opts.telemetryBackend.spansTable,
    logsTable: opts.telemetryBackend.logsTable,
    metricsTable: opts.telemetryBackend.metricsTable,
  });
}

export async function runIcebergOrganizationDataRetention(
  organizations: readonly DataRetentionOrganization[],
  opts: IcebergDataRetentionOptions,
): Promise<DataRetentionResult> {
  const rowsDeleted = emptyDeleted();
  const maintenance = emptyMaintenance();
  if (organizations.length === 0) {
    return {
      projectsProcessed: 0,
      organizationsProcessed: 0,
      rowsDeleted,
      maintenance,
    };
  }

  const deleteConfig = retentionDeleteConfig(opts);
  for (const organization of organizations) {
    const tables = icebergOrganizationRetentionTables(organization, opts);
    await deleteIcebergExpiredOrganizationTelemetry(
      organization,
      opts.executor,
      tables,
      rowsDeleted,
      maintenance,
      deleteConfig,
      opts.signal,
    );
  }

  return {
    projectsProcessed: 0,
    organizationsProcessed: organizations.length,
    rowsDeleted,
    maintenance,
  };
}

async function deleteIcebergExpiredOrganizationTelemetry(
  organization: DataRetentionOrganization,
  executor: IcebergRetentionExecutor,
  tables: IcebergRetentionTables,
  rowsDeleted: DataRetentionRowsDeleted,
  maintenance: DataRetentionMaintenanceStats,
  deleteConfig: IcebergRetentionDeleteConfig,
  signal?: AbortSignal,
): Promise<void> {
  rowsDeleted.spans += await deleteExpiredOrganizationRows(executor, {
    table: tables.spansTable,
    organization,
    maintenance,
    deleteConfig,
    signal,
  });

  rowsDeleted.logs += await deleteExpiredOrganizationRows(executor, {
    table: tables.logsTable,
    organization,
    maintenance,
    deleteConfig,
    signal,
  });

  rowsDeleted.metrics += await deleteExpiredOrganizationRows(executor, {
    table: tables.metricsTable,
    organization,
    maintenance,
    deleteConfig,
    signal,
  });
  rowsDeleted.traces += await deleteExpiredOrganizationRows(executor, {
    table: tables.traceSummariesTable,
    organization,
    maintenance,
    deleteConfig,
    signal,
  });
}

async function deleteExpiredOrganizationRows(
  executor: IcebergRetentionExecutor,
  opts: {
    readonly table: string;
    readonly organization: DataRetentionOrganization;
    readonly maintenance: DataRetentionMaintenanceStats;
    readonly deleteConfig: IcebergRetentionDeleteConfig;
    readonly signal?: AbortSignal;
  },
): Promise<number> {
  const result = await executor.executeRetentionDelete(
    {
      table: opts.table,
      cutoffDate: retentionCutoffDate(opts.organization.cutoffMs),
      maxFiles: opts.deleteConfig.maxFiles,
    },
    executionOptions(opts.signal),
  );
  addMaintenance(opts.maintenance, result.maintenance);
  return result.rowsAffected;
}

function retentionDeleteConfig(opts: IcebergDataRetentionOptions): IcebergRetentionDeleteConfig {
  return {
    maxFiles: positiveInteger(opts.deleteMaxFiles, DEFAULT_DATA_RETENTION_DELETE_MAX_FILES),
  };
}

function addMaintenance(
  target: DataRetentionMaintenanceStats,
  source: Partial<DataRetentionMaintenanceStats> | undefined,
): void {
  if (!source) return;
  target.icebergDataFilesDeleted += source.icebergDataFilesDeleted ?? 0;
  target.icebergRowsDeleted += source.icebergRowsDeleted ?? 0;
  target.icebergManifestFilesWritten += source.icebergManifestFilesWritten ?? 0;
  target.icebergSnapshotsCommitted += source.icebergSnapshotsCommitted ?? 0;
  target.icebergFileDeleteLimitReached += source.icebergFileDeleteLimitReached ?? 0;
}

function retentionCutoffDate(cutoffMs: number): string {
  return new Date(Math.max(0, Math.floor(cutoffMs))).toISOString().slice(0, 10);
}

function icebergOrganizationRetentionTables(
  organization: DataRetentionOrganization,
  opts: IcebergDataRetentionOptions,
): IcebergRetentionTables {
  const tables = telemetryOrgTables(organization.organizationId, {
    spansTable: opts.spansTable ?? DEFAULT_SPANS_TABLE,
    logsTable: opts.logsTable ?? DEFAULT_LOGS_TABLE,
    metricsTable: opts.metricsTable ?? DEFAULT_METRICS_TABLE,
    traceSummariesTable: opts.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE,
  });
  return {
    spansTable: icebergIdentifierName(tables.spansTable),
    logsTable: icebergIdentifierName(tables.logsTable),
    metricsTable: icebergIdentifierName(tables.metricsTable),
    traceSummariesTable: icebergIdentifierName(tables.traceSummariesTable),
  };
}

function icebergIdentifierName(name: string): string {
  const parts = name.split('.');
  if (parts.length === 0 || parts.some((part) => !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(part))) {
    throw new Error(`Invalid Iceberg identifier: ${name}`);
  }
  return parts.join('.');
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

function executionOptions(
  signal: AbortSignal | undefined,
): TelemetryQueryExecutionOptions | undefined {
  return signal ? { signal } : undefined;
}

function emptyDeleted(): DataRetentionRowsDeleted {
  return { traces: 0, spans: 0, logs: 0, metrics: 0, metricAggregates: 0, blobs: 0 };
}

function emptyMaintenance(): DataRetentionMaintenanceStats {
  return {
    icebergDataFilesDeleted: 0,
    icebergRowsDeleted: 0,
    icebergManifestFilesWritten: 0,
    icebergSnapshotsCommitted: 0,
    icebergFileDeleteLimitReached: 0,
  };
}
