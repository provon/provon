import { nonNegativeInteger, positiveInteger } from '@provon/observability/env-integer';

export interface OtlpRuntimeOptions {
  readonly maxBodyBytes: number;
  readonly maxBatchBytes: number;
  readonly maxJobBytes: number;
  readonly workerIntervalMs: number;
  readonly workerBatchSize: number;
  readonly workerLockMs: number;
  readonly flushMaxRows: number;
  readonly flushMaxBytes: number;
  readonly cleanupIntervalMs: number;
  readonly cleanupOlderThanMs: number;
  readonly maxPendingJobs: number;
}

export const DEFAULT_OTLP_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_OTLP_MAX_BATCH_BYTES = 16 * 1024 * 1024;
export const DEFAULT_OTLP_MAX_JOB_BYTES = DEFAULT_OTLP_MAX_BATCH_BYTES;
export const DEFAULT_OTLP_WORKER_INTERVAL_MS = 250;
export const DEFAULT_OTLP_WORKER_BATCH_SIZE = 50;
export const DEFAULT_OTLP_WORKER_LOCK_MS = 60_000;
export const DEFAULT_OTLP_FLUSH_MAX_ROWS = 2_000;
export const DEFAULT_OTLP_FLUSH_MAX_BYTES = 8 * 1024 * 1024;
export const DEFAULT_OTLP_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_OTLP_MAX_PENDING_JOBS = 10_000;

/**
 * Shared OTLP option loader.
 *
 * The Node self-hosted server drives ingest on an interval loop and runs its
 * own completed-job cleanup, so it reads `workerIntervalMs`,
 * `cleanupIntervalMs`, and `cleanupOlderThanMs` from env (the default,
 * `schedule: 'read'`). Cloudflare Workers ingest via queue triggers and run
 * cleanup from the Maintenance Worker cron, so they pass
 * `schedule: 'default'` to pin those fields to their internal defaults without
 * reading env bindings that do not exist on the platform.
 *
 * `workerLockMs` (the queue claim lease) is read on both platforms because
 * the shared ingest worker uses it on both.
 */
export interface LoadOtlpOptionsOptions {
  /**
   * `read` (default) reads interval/cleanup schedule from env.
   * `default` pins them to their internal defaults (Cloudflare Workers).
   */
  readonly schedule?: 'read' | 'default';
}

export function loadOtlpOptions(
  source: object,
  issues: string[],
  options: LoadOtlpOptionsOptions = {},
): OtlpRuntimeOptions {
  const readSchedule = options.schedule ?? 'read';
  return {
    maxBodyBytes: positiveInteger(source, 'PROVON_OTLP_MAX_BYTES', DEFAULT_OTLP_MAX_BYTES, issues),
    maxBatchBytes: positiveInteger(
      source,
      'PROVON_OTLP_MAX_BATCH_BYTES',
      DEFAULT_OTLP_MAX_BATCH_BYTES,
      issues,
    ),
    maxJobBytes: positiveInteger(
      source,
      'PROVON_OTLP_MAX_JOB_BYTES',
      DEFAULT_OTLP_MAX_JOB_BYTES,
      issues,
    ),
    workerIntervalMs:
      readSchedule === 'read'
        ? nonNegativeInteger(
            source,
            'PROVON_OTLP_WORKER_INTERVAL_MS',
            DEFAULT_OTLP_WORKER_INTERVAL_MS,
            issues,
          )
        : DEFAULT_OTLP_WORKER_INTERVAL_MS,
    workerBatchSize: positiveInteger(
      source,
      'PROVON_OTLP_WORKER_BATCH_SIZE',
      DEFAULT_OTLP_WORKER_BATCH_SIZE,
      issues,
    ),
    workerLockMs: positiveInteger(
      source,
      'PROVON_OTLP_WORKER_LOCK_MS',
      DEFAULT_OTLP_WORKER_LOCK_MS,
      issues,
    ),
    flushMaxRows: positiveInteger(
      source,
      'PROVON_OTLP_FLUSH_MAX_ROWS',
      DEFAULT_OTLP_FLUSH_MAX_ROWS,
      issues,
    ),
    flushMaxBytes: positiveInteger(
      source,
      'PROVON_OTLP_FLUSH_MAX_BYTES',
      DEFAULT_OTLP_FLUSH_MAX_BYTES,
      issues,
    ),
    cleanupIntervalMs:
      readSchedule === 'read'
        ? nonNegativeInteger(
            source,
            'PROVON_OTLP_CLEANUP_INTERVAL_MS',
            DEFAULT_OTLP_CLEANUP_INTERVAL_MS,
            issues,
          )
        : DEFAULT_OTLP_CLEANUP_INTERVAL_MS,
    cleanupOlderThanMs:
      readSchedule === 'read'
        ? positiveInteger(
            source,
            'PROVON_OTLP_CLEANUP_OLDER_THAN_MS',
            DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS,
            issues,
          )
        : DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS,
    maxPendingJobs: positiveInteger(
      source,
      'PROVON_OTLP_MAX_PENDING_JOBS',
      DEFAULT_OTLP_MAX_PENDING_JOBS,
      issues,
    ),
  };
}
