import type {
  DataRetentionMaintenanceStats,
  DataRetentionResult,
} from '@provon/observability/data-retention';
import type { BlobStore } from '@provon/observability/blob-store';
import type { BasinSqlTelemetryConfig } from '../../config/worker-config.js';
import { listProjectRetentionTargets } from '@provon/meta-store/observability/project-retention-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { deleteExpiredTelemetryBlobs } from '@provon/telemetry-store/retention/duckdb-retention';
import type {
  TelemetryRetentionCategory,
  TelemetryRetentionPolicy,
} from '@provon/api/bindings/telemetry-retention-policy';

interface WorkerTelemetryRetentionTableBindings {
  readonly PROVON_TELEMETRY_TRACE_SUMMARIES_TABLE?: string;
}

export interface WorkerTelemetryDataRetentionOptions {
  readonly metaDb: MetaDb;
  readonly telemetryBackend?: BasinSqlTelemetryConfig;
  readonly dataRetention?: unknown;
  readonly env: WorkerTelemetryRetentionTableBindings;
  readonly blobStore?: BlobStore;
  readonly nowMs?: number;
  readonly clock?: () => number;
  /**
   * Optional commercial retention policy. Absent means the community default:
   * no row-level deletion and no Iceberg warehouse purge. The policy owns plan
   * windows and the purge delegate; this job owns scheduling and accounting.
   */
  readonly retentionPolicy?: TelemetryRetentionPolicy;
}

const WAREHOUSE_PURGE_CATEGORIES: readonly TelemetryRetentionCategory[] = [
  'spans',
  'logs',
  'metrics',
];

/**
 * Community retention only prunes soft-deleted projects and their blobs. Commercial
 * plan-specific retention windows remain owned by the private SaaS repository.
 */
export async function runWorkerTelemetryDataRetentionOnce(
  opts: WorkerTelemetryDataRetentionOptions,
): Promise<DataRetentionResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const projects = await listProjectRetentionTargets(opts.metaDb, nowMs);
  const blobs = await deleteExpiredTelemetryBlobs(projects, opts.blobStore);

  const purgeTotals = await runWarehousePurge(opts.retentionPolicy, projects, nowMs);

  return {
    projectsProcessed: projects.length,
    organizationsProcessed: purgeTotals.organizationsProcessed,
    rowsDeleted: {
      traces: 0,
      spans: purgeTotals.spans,
      logs: purgeTotals.logs,
      metrics: purgeTotals.metrics,
      metricAggregates: 0,
      blobs,
    },
    maintenance: emptyMaintenance(),
  };
}

/**
 * Invokes the commercial warehouse purge delegate once per eligible
 * organization per telemetry category. Community deployments pass no delegate,
 * so this path remains a zero-row no-op and the existing neutral result shape
 * is unchanged.
 */
async function runWarehousePurge(
  policy: TelemetryRetentionPolicy | undefined,
  projects: readonly { organizationId: string }[],
  nowMs: number,
): Promise<{
  organizationsProcessed: number;
  spans: number;
  logs: number;
  metrics: number;
}> {
  const purge = policy?.purgeWarehouseOrganization;
  if (!purge) return { organizationsProcessed: 0, spans: 0, logs: 0, metrics: 0 };

  const organizationIds = [...new Set(projects.map((project) => project.organizationId))];
  let spans = 0;
  let logs = 0;
  let metrics = 0;
  for (const organizationId of organizationIds) {
    for (const category of WAREHOUSE_PURGE_CATEGORIES) {
      const windowMs = policy?.resolveTelemetryRetentionWindowMs?.({
        organizationId,
        category,
        nowMs,
      });
      if (windowMs === undefined) continue;
      const result = await purge({
        organizationId,
        category,
        beforeMs: nowMs - windowMs,
        nowMs,
      });
      if (category === 'spans') spans += result.deletedRows;
      else if (category === 'logs') logs += result.deletedRows;
      else metrics += result.deletedRows;
    }
  }
  return { organizationsProcessed: organizationIds.length, spans, logs, metrics };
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
