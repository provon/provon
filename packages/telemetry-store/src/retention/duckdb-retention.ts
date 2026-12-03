import { sql, type SQL } from 'drizzle-orm';
import type {
  DataRetentionProject,
  DataRetentionResult,
  DataRetentionRowsDeleted,
} from '@provon/observability/data-retention';
import { blobProjectPrefix, parseBlobDateKey } from '@provon/observability/blob-keys';
import type { BlobStore } from '@provon/observability/blob-store';
import { duckDbIdentifier, nullableNumber } from '../duckdb/sql.js';
import {
  compileSqlObject,
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
  type TelemetryTransactionExecutor,
} from '../sql/query-executor.js';
import {
  DEFAULT_LOGS_TABLE,
  DEFAULT_METRICS_TABLE,
  DEFAULT_SPANS_TABLE,
  DEFAULT_TRACE_SUMMARIES_TABLE,
  DEFAULT_USAGE_FACTS_TABLE,
} from '../schema/table-names.js';
import { DuckDBTraceSummaryMaterializer } from '../traces/duckdb-trace-summary-materializer.js';

export interface DuckDBDataRetentionOptions {
  spansTable?: string;
  logsTable?: string;
  metricsTable?: string;
  traceSummariesTable?: string;
  usageFactsTable?: string;
  executor: TelemetryQueryExecutor;
  blobStore?: BlobStore;
}

const RETENTION_SUMMARY_TRACE_REFRESH_CHUNK_SIZE = 500;
const RETENTION_MANAGED_BLOB_KINDS = new Set([
  'trace-attachments',
  'conversation-evidence-snapshots',
]);

interface RetentionAffectedTraceRow {
  project_id: string;
  trace_id: string;
}

export async function runDuckDBProjectDataRetention(
  projects: readonly DataRetentionProject[],
  duckdb: DuckDBDataRetentionOptions,
): Promise<DataRetentionResult> {
  const rowsDeleted = emptyDeleted();
  if (projects.length === 0) {
    rowsDeleted.blobs += await deleteExpiredTelemetryBlobs(projects, duckdb.blobStore);
    return { projectsProcessed: 0, rowsDeleted };
  }

  const spansTableName = duckdb.spansTable ?? DEFAULT_SPANS_TABLE;
  const logsTableName = duckdb.logsTable ?? DEFAULT_LOGS_TABLE;
  const metricsTableName = duckdb.metricsTable ?? DEFAULT_METRICS_TABLE;
  const traceSummariesTableName = duckdb.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE;
  const usageFactsTableName = duckdb.usageFactsTable ?? DEFAULT_USAGE_FACTS_TABLE;

  const spansTable = duckDbIdentifier(spansTableName);
  const logsTable = duckDbIdentifier(logsTableName);
  const metricsTable = duckDbIdentifier(metricsTableName);
  const traceSummariesTable = duckDbIdentifier(traceSummariesTableName);
  const usageFactsTable = duckDbIdentifier(usageFactsTableName);

  // Read-only: identify affected traces outside any transaction.
  const affectedTraceIdsByProject = await readRetentionAffectedTraceIdsByProject(duckdb.executor, {
    spansTable,
    traceSummariesTable,
    projects,
  });

  // Each table deletion runs in its own transaction so a failure in one
  // table does not roll back deletions in the others.
  try {
    rowsDeleted.spans = await executeRequiredTelemetryTransaction(
      duckdb.executor,
      'retentionDeleteSpans',
      (executor) =>
        deleteExpiredRowsForProjects(executor, {
          table: spansTable,
          timeColumn: 'start_ms',
          projects,
        }),
    );
  } catch (error) {
    console.error('[retention] spans deletion failed', error);
  }

  try {
    rowsDeleted.logs = await executeRequiredTelemetryTransaction(
      duckdb.executor,
      'retentionDeleteLogs',
      (executor) =>
        deleteExpiredRowsForProjects(executor, {
          table: logsTable,
          timeColumn: 'time_ms',
          projects,
        }),
    );
  } catch (error) {
    console.error('[retention] logs deletion failed', error);
  }

  try {
    rowsDeleted.metrics = await executeRequiredTelemetryTransaction(
      duckdb.executor,
      'retentionDeleteMetrics',
      (executor) =>
        deleteExpiredRowsForProjects(executor, {
          table: metricsTable,
          timeColumn: 'time_ms',
          projects,
        }),
    );
  } catch (error) {
    console.error('[retention] metrics deletion failed', error);
  }

  try {
    await executeRequiredTelemetryTransaction(
      duckdb.executor,
      'retentionDeleteUsageFacts',
      (executor) =>
        deleteExpiredRowsForProjects(executor, {
          table: usageFactsTable,
          timeColumn: 'occurred_at',
          projects,
        }),
    );
  } catch (error) {
    console.error('[retention] usage facts deletion failed', error);
  }

  // Refresh affected trace summaries after spans deletion, in its own
  // transaction.
  try {
    await executeRequiredTelemetryTransaction(
      duckdb.executor,
      'retentionRefreshSummaries',
      (executor) =>
        refreshRetentionAffectedTraceSummaries(executor, {
          spansTable: spansTableName,
          traceSummariesTable: traceSummariesTableName,
          projects,
          affectedTraceIdsByProject,
        }),
    );
  } catch (error) {
    console.error('[retention] trace summary refresh failed', error);
  }

  rowsDeleted.blobs += await deleteExpiredTelemetryBlobs(projects, duckdb.blobStore);
  return {
    projectsProcessed: projects.length,
    rowsDeleted,
  };
}

export async function deleteExpiredTelemetryBlobs(
  projects: readonly DataRetentionProject[],
  blobStore: BlobStore | undefined,
): Promise<number> {
  if (!blobStore?.listPrefix) return 0;
  const prefixes = new Set<string>();
  const keys: string[] = [];

  for (const project of projects) {
    for await (const entry of blobStore.listPrefix(blobProjectPrefix(project))) {
      const parsed = parseBlobDateKey(entry.key);
      if (!parsed || !RETENTION_MANAGED_BLOB_KINDS.has(parsed.objectKind)) continue;
      if (parsed.dayEndMs > project.cutoffMs) continue;
      if (blobStore.deletePrefix) {
        prefixes.add(parsed.objectDayPrefix);
      } else {
        keys.push(entry.key);
      }
    }
  }

  if (blobStore.deletePrefix) {
    let deleted = 0;
    for (const prefix of prefixes) {
      deleted += (await blobStore.deletePrefix(prefix)).deleted;
    }
    return deleted;
  }
  if (!blobStore.delete) return 0;
  let deleted = 0;
  for (const key of keys) {
    await blobStore.delete(key);
    deleted += 1;
  }
  return deleted;
}

async function readRetentionAffectedTraceIdsByProject(
  executor: TelemetryQueryExecutor,
  opts: {
    spansTable: SQL;
    traceSummariesTable: SQL;
    projects: readonly DataRetentionProject[];
  },
): Promise<Map<string, string[]>> {
  const cutoffRows = retentionCutoffRows(opts.projects);
  const { rows } = await executor.execute<RetentionAffectedTraceRow>(
    compileSqlObject(sql`
      WITH expired_projects(project_id, cutoff_ms) AS (
        VALUES ${sql.join(cutoffRows, sql`, `)}
      )
      SELECT DISTINCT affected.project_id, affected.trace_id
      FROM (
        SELECT s.project_id, s.trace_id
        FROM ${opts.spansTable} AS s
        JOIN expired_projects AS expired
          ON expired.project_id = s.project_id
        WHERE s.start_ms < expired.cutoff_ms
        UNION
        SELECT ts.project_id, ts.trace_id
        FROM ${opts.traceSummariesTable} AS ts
        JOIN expired_projects AS expired
          ON expired.project_id = ts.project_id
        WHERE ts.started_at < expired.cutoff_ms
      ) AS affected
      ORDER BY affected.project_id ASC, affected.trace_id ASC
    `),
  );

  const byProject = new Map<string, string[]>();
  for (const row of rows) {
    const projectId = String(row.project_id);
    const traceId = String(row.trace_id);
    const traceIds = byProject.get(projectId);
    if (traceIds) {
      traceIds.push(traceId);
    } else {
      byProject.set(projectId, [traceId]);
    }
  }
  return byProject;
}

async function refreshRetentionAffectedTraceSummaries(
  executor: TelemetryTransactionExecutor,
  opts: {
    spansTable: string;
    traceSummariesTable: string;
    projects: readonly DataRetentionProject[];
    affectedTraceIdsByProject: ReadonlyMap<string, readonly string[]>;
  },
): Promise<void> {
  if (opts.affectedTraceIdsByProject.size === 0) return;
  const projectsById = new Map(opts.projects.map((project) => [project.projectId, project]));
  const traceSummaryMaterializer = new DuckDBTraceSummaryMaterializer({
    executor: executor as TelemetryQueryExecutor,
    spansTable: opts.spansTable,
    traceSummariesTable: opts.traceSummariesTable,
  });

  for (const [projectId, traceIds] of opts.affectedTraceIdsByProject) {
    const project = projectsById.get(projectId);
    if (!project) continue;
    for (const chunk of chunks(traceIds, RETENTION_SUMMARY_TRACE_REFRESH_CHUNK_SIZE)) {
      await traceSummaryMaterializer.materializeSummariesForTraceIdsInTransaction(
        executor,
        project.projectId,
        chunk,
      );
    }
  }
}

async function deleteExpiredRowsForProjects(
  executor: TelemetryQueryExecutor,
  opts: {
    table: SQL;
    timeColumn: string;
    projects: readonly DataRetentionProject[];
  },
): Promise<number> {
  const deleted = await countExpiredRowsForProjects(executor, opts);
  const cutoffRows = retentionCutoffRows(opts.projects);

  await executor.execute(
    compileSqlObject(sql`
      WITH expired_projects(project_id, cutoff_ms) AS (
        VALUES ${sql.join(cutoffRows, sql`, `)}
      )
      DELETE FROM ${opts.table} AS target
      USING expired_projects AS expired
      WHERE target.project_id = expired.project_id
        AND ${sql.raw(`target.${opts.timeColumn}`)} < expired.cutoff_ms
    `),
  );
  return deleted;
}

async function countExpiredRowsForProjects(
  executor: TelemetryQueryExecutor,
  opts: {
    table: SQL;
    timeColumn: string;
    projects: readonly DataRetentionProject[];
  },
): Promise<number> {
  const cutoffRows = retentionCutoffRows(opts.projects);

  const { rows } = await executor.execute<{ count: number | bigint | string | null }>(
    compileSqlObject(sql`
      WITH expired_projects(project_id, cutoff_ms) AS (
        VALUES ${sql.join(cutoffRows, sql`, `)}
      )
      SELECT count(*) AS count
      FROM ${opts.table} AS target
      JOIN expired_projects AS expired
        ON target.project_id = expired.project_id
      WHERE ${sql.raw(`target.${opts.timeColumn}`)} < expired.cutoff_ms
    `),
  );
  return nullableNumber(rows[0]?.count) ?? 0;
}

function retentionCutoffRows(projects: readonly DataRetentionProject[]): SQL[] {
  return projects.map((project) => {
    return sql`(${project.projectId}, ${Math.max(0, Math.floor(project.cutoffMs))})`;
  });
}

function chunks<T>(values: readonly T[], chunkSize: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < values.length; offset += chunkSize) {
    result.push(values.slice(offset, offset + chunkSize));
  }
  return result;
}

function emptyDeleted(): DataRetentionRowsDeleted {
  return { traces: 0, spans: 0, logs: 0, metrics: 0, metricAggregates: 0, blobs: 0 };
}
