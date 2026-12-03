import type {
  DataRetentionProject,
  DataRetentionResult,
  DataRetentionRunner,
  DataRetentionRowsDeleted,
} from '@provon/observability/data-retention';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import type { BlobStore } from '@provon/observability/blob-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { listProjectRetentionTargets } from '@provon/meta-store/observability/project-retention-store';
import { runDuckDBProjectDataRetention } from '@provon/telemetry-store/retention/duckdb-retention';
import {
  executeWithRetentionRetry,
  type RetentionConnection,
} from '@provon/telemetry-store/retention/retention-retry';
import {
  DEFAULT_LOGS_TABLE,
  DEFAULT_METRICS_TABLE,
  DEFAULT_SPANS_TABLE,
} from '@provon/telemetry-store/schema/table-names';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import { provisionTenantTelemetryDbConfig } from '@provon/telemetry-store/tenant/tenant-telemetry';
import { runCleanupTasks } from '../cleanup.js';
import { startPeriodicTask, type PeriodicTaskLease } from './scheduler/periodic-task.js';
import {
  createDuckDBExecutor,
  type DuckDBConnectionOptions,
  type DuckDBExecutor,
} from '../platform/duckdb/query-executor.js';
import { createSchemaInitializedDuckDBExecutor } from '../platform/duckdb/schema.js';

export interface DataRetentionLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/**
 * Where retention deletes run.
 *
 * Supplying `executor` targets that connection directly and disables tenant
 * fan-out; otherwise connections are opened from `localPath`, once per
 * organization when tenant isolation is enabled.
 */
export interface DataRetentionTarget extends DuckDBConnectionOptions {
  spansTable?: string;
  logsTable?: string;
  metricsTable?: string;
  tenantIsolation?: TelemetryDbConfig['tenantIsolation'];
  executor?: TelemetryQueryExecutor;
}

/**
 * Every knob the retention runner accepts, in one place.
 *
 * These used to be split across a "connection" bag and a "run" bag that both
 * declared `batchSize`, `maxRetries`, `deleteTimeoutMs`, `logger` and
 * `blobStore` as optional. Callers could set a value on either one, the runner
 * read only some of them, and because every field was optional on both types
 * the compiler could not see the difference — `deleteTimeoutMs` was silently
 * dropped that way. One flat type means one place to pass a value and one place
 * to read it.
 */
export interface DataRetentionRunnerOptions {
  readonly target: DataRetentionTarget;
  /** Poll interval for the scheduled loop; `0` disables scheduling. */
  readonly intervalMs: number;
  readonly runImmediately?: boolean;
  readonly batchSize?: number;
  /** Aborts an in-flight delete once exceeded; `0` or unset disables the timeout. */
  readonly deleteTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly logger?: DataRetentionLogger;
  readonly blobStore?: BlobStore;
  readonly onError?: (error: unknown) => void;
  readonly lease?: PeriodicTaskLease;
  readonly nowMs?: number;
}

const DEFAULT_BATCH_SIZE = 10;

export function createDuckDBDataRetentionRunner(
  db: MetaDb,
  options: DataRetentionRunnerOptions,
): DataRetentionRunner {
  const logger = options.logger ?? consoleRetentionLogger;
  let running: Promise<DataRetentionResult> | null = null;

  const runOnce = async (): Promise<DataRetentionResult> => {
    running ??= (async () => {
      const projects = await listProjectRetentionTargets(db, options.nowMs ?? Date.now());
      return runAcrossTenants(projects, options, logger);
    })().finally(() => {
      running = null;
    });
    return running;
  };

  const scheduled =
    options.intervalMs > 0
      ? startPeriodicTask({
          intervalMs: options.intervalMs,
          runImmediately: options.runImmediately,
          onErrorLabel: '[data-retention] failed to delete expired project data',
          ...(options.onError ? { onError: options.onError } : {}),
          ...(options.lease ? { lease: options.lease } : {}),
          tick: () => runOnce(),
        })
      : null;

  return {
    runOnce,
    async stop() {
      const activeRun = running;
      await runCleanupTasks(
        [
          ...(scheduled ? [() => scheduled.stop()] : []),
          ...(activeRun ? [async () => void (await activeRun)] : []),
        ],
        'Failed to stop DuckDB data retention resources',
      );
    },
  };
}

/** Tables plus the executor to run the deletes against. */
interface ResolvedRetentionScope {
  readonly executor: TelemetryQueryExecutor;
  readonly spansTable?: string;
  readonly logsTable?: string;
  readonly metricsTable?: string;
}

/**
 * RetentionConnection implementation for DuckDB.
 * Wraps a raw DuckDBExecutor and supports connection rebuild for fatal error recovery.
 * When the executor is injected (no localPath), rebuild is a no-op.
 */
class DuckDBRetentionConnection implements RetentionConnection {
  private raw: DuckDBExecutor | null;
  private current: TelemetryQueryExecutor;
  private readonly localPath: string | null;

  constructor(executor: TelemetryQueryExecutor, localPath: string | null) {
    this.raw = isDuckDBExecutor(executor) ? executor : null;
    this.current = createSchemaInitializedDuckDBExecutor(executor);
    this.localPath = localPath;
  }

  get executor(): TelemetryQueryExecutor {
    return this.current;
  }

  async rebuild(): Promise<TelemetryQueryExecutor> {
    if (!this.localPath || !this.raw) {
      return this.current;
    }
    try {
      await this.raw.close();
    } catch {
      // ignore close errors during rebuild
    }
    const newRaw = createDuckDBExecutor({ localPath: this.localPath });
    this.raw = newRaw;
    this.current = createSchemaInitializedDuckDBExecutor(newRaw);
    return this.current;
  }

  async close(): Promise<void> {
    await this.raw?.close();
  }
}

function isDuckDBExecutor(executor: TelemetryQueryExecutor): executor is DuckDBExecutor {
  return typeof (executor as DuckDBExecutor).close === 'function';
}

async function runAcrossTenants(
  projects: readonly DataRetentionProject[],
  options: DataRetentionRunnerOptions,
  logger: DataRetentionLogger,
): Promise<DataRetentionResult> {
  const target = options.target;

  if (target.executor) {
    const connection = new DuckDBRetentionConnection(target.executor, null);
    try {
      return runProjects(
        projects,
        connection,
        { ...scopeTables(target), executor: target.executor },
        options,
        logger,
      );
    } finally {
      await connection.close();
    }
  }

  if (target.tenantIsolation?.mode !== 'organization') {
    const connection = new DuckDBRetentionConnection(
      createDuckDBExecutor(target),
      target.localPath,
    );
    try {
      return await runProjects(
        projects,
        connection,
        { ...scopeTables(target), executor: connection.executor },
        options,
        logger,
      );
    } finally {
      await connection.close();
    }
  }

  const rowsDeleted = emptyDeleted();
  let projectsProcessed = 0;
  for (const group of groupProjectsByOrganization(projects)) {
    const tenantConfig = await provisionTenantTelemetryDbConfig(
      toTelemetryDbConfig(target),
      group.organizationId,
    );
    const connection = new DuckDBRetentionConnection(
      createDuckDBExecutor(tenantConfig),
      tenantConfig.localPath,
    );
    try {
      const result = await runProjects(
        group.projects,
        connection,
        {
          executor: connection.executor,
          spansTable: tenantConfig.spansTable,
          logsTable: tenantConfig.logsTable,
          metricsTable: tenantConfig.metricsTable,
        },
        options,
        logger,
      );
      projectsProcessed += result.projectsProcessed;
      addDeleted(rowsDeleted, result.rowsDeleted);
    } finally {
      await connection.close();
    }
  }
  return { projectsProcessed, rowsDeleted };
}

async function runProjects(
  projects: readonly DataRetentionProject[],
  connection: RetentionConnection,
  scope: ResolvedRetentionScope,
  options: DataRetentionRunnerOptions,
  logger: DataRetentionLogger,
): Promise<DataRetentionResult> {
  const batchSize = positiveInt(options.batchSize, DEFAULT_BATCH_SIZE);
  const rowsDeleted = emptyDeleted();
  let projectsProcessed = 0;

  for (let offset = 0; offset < projects.length; offset += batchSize) {
    const batch = projects.slice(offset, offset + batchSize);
    await Promise.all(
      batch.map(async (project) => {
        logger.info('[data-retention] deleting expired DuckDB telemetry', {
          projectId: project.projectId,
          retentionDays: project.retentionDays,
          cutoffMs: project.cutoffMs,
        });
        const resultHolder: { result: DataRetentionResult | null } = { result: null };
        const retryResult = await executeWithRetentionRetry(
          connection,
          async (executor): Promise<void> => {
            resultHolder.result = await runWithDeleteTimeout(
              options.deleteTimeoutMs,
              executor,
              (scopedExecutor) =>
                runDuckDBProjectDataRetention([project], {
                  ...scopeTables(scope),
                  ...(options.blobStore ? { blobStore: options.blobStore } : {}),
                  executor: scopedExecutor,
                }),
            );
          },
        );
        if (retryResult.status === 'skipped_fatal') {
          logger.warn('[data-retention] project skipped after fatal error recovery failure', {
            projectId: project.projectId,
            error: retryResult.error?.message,
          });
        }
        if (resultHolder.result) {
          addDeleted(rowsDeleted, resultHolder.result.rowsDeleted);
        }
        projectsProcessed += 1;
      }),
    );
  }

  logger.info('[data-retention] DuckDB retention run completed', {
    projectsProcessed,
    rowsDeleted,
  });
  return { projectsProcessed, rowsDeleted };
}

function scopeTables(scope: { spansTable?: string; logsTable?: string; metricsTable?: string }): {
  spansTable?: string;
  logsTable?: string;
  metricsTable?: string;
} {
  return {
    ...(scope.spansTable ? { spansTable: scope.spansTable } : {}),
    ...(scope.logsTable ? { logsTable: scope.logsTable } : {}),
    ...(scope.metricsTable ? { metricsTable: scope.metricsTable } : {}),
  };
}

function toTelemetryDbConfig(target: DataRetentionTarget): TelemetryDbConfig {
  return {
    kind: 'duckdb',
    localPath: target.localPath,
    tenantIsolation: target.tenantIsolation,
    spansTable: target.spansTable ?? DEFAULT_SPANS_TABLE,
    logsTable: target.logsTable ?? DEFAULT_LOGS_TABLE,
    metricsTable: target.metricsTable ?? DEFAULT_METRICS_TABLE,
  };
}

function groupProjectsByOrganization(
  projects: readonly DataRetentionProject[],
): Array<{ organizationId: string; projects: DataRetentionProject[] }> {
  const groups = new Map<string, DataRetentionProject[]>();
  for (const project of projects) {
    const group = groups.get(project.organizationId);
    if (group) group.push(project);
    else groups.set(project.organizationId, [project]);
  }
  return Array.from(groups, ([organizationId, groupProjects]) => ({
    organizationId,
    projects: groupProjects,
  }));
}

function emptyDeleted(): DataRetentionRowsDeleted {
  return { traces: 0, spans: 0, logs: 0, metrics: 0, metricAggregates: 0, blobs: 0 };
}

function addDeleted(target: DataRetentionRowsDeleted, delta: DataRetentionRowsDeleted): void {
  target.traces += delta.traces;
  target.spans += delta.spans;
  target.logs += delta.logs;
  target.metrics += delta.metrics;
  target.metricAggregates += delta.metricAggregates;
  target.blobs += delta.blobs;
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

async function runWithDeleteTimeout<T>(
  timeoutMs: number | undefined,
  executor: TelemetryQueryExecutor,
  action: (executor: TelemetryQueryExecutor) => Promise<T>,
): Promise<T> {
  const timeout = positiveInt(timeoutMs, 0);
  if (timeout <= 0) return action(executor);
  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort(new Error(`DuckDB retention delete exceeded ${timeout}ms`));
  }, timeout);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    return await action(withAbortSignal(executor, abort.signal));
  } finally {
    clearTimeout(timer);
  }
}

function withAbortSignal(
  executor: TelemetryQueryExecutor,
  signal: AbortSignal,
): TelemetryQueryExecutor {
  return {
    execute(query, options) {
      return executor.execute(query, { ...options, signal: options?.signal ?? signal });
    },
    ...(executor.transaction
      ? {
          transaction<T>(fn: (executor: TelemetryQueryExecutor) => Promise<T>): Promise<T> {
            return executor.transaction!((tx) => fn(withAbortSignal(tx, signal)));
          },
        }
      : {}),
  };
}

const consoleRetentionLogger: DataRetentionLogger = {
  info(message, meta) {
    console.info(message, meta ?? {});
  },
  warn(message, meta) {
    console.warn(message, meta ?? {});
  },
  error(message, meta) {
    console.error(message, meta ?? {});
  },
};
