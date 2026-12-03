import { nonNegativeInteger, positiveInteger } from './env-integer.js';

export interface DataRetentionProject {
  projectId: string;
  organizationId: string;
  billingPlan?: string;
  retentionDays: number;
  cutoffMs: number;
}

export interface DataRetentionOrganization {
  organizationId: string;
  billingPlan?: string;
  retentionDays: number;
  cutoffMs: number;
}

export interface DataRetentionRowsDeleted {
  traces: number;
  spans: number;
  logs: number;
  metrics: number;
  metricAggregates: number;
  blobs: number;
}

export interface DataRetentionMaintenanceStats {
  icebergDataFilesDeleted: number;
  icebergRowsDeleted: number;
  icebergManifestFilesWritten: number;
  icebergSnapshotsCommitted: number;
  icebergFileDeleteLimitReached: number;
}

export interface DataRetentionResult {
  projectsProcessed: number;
  organizationsProcessed?: number;
  rowsDeleted: DataRetentionRowsDeleted;
  maintenance?: DataRetentionMaintenanceStats;
}

export interface DataRetentionRunner {
  runOnce(): Promise<DataRetentionResult>;
  stop(): Promise<void>;
}

export interface DataRetentionOptions {
  readonly intervalMs: number;
  readonly batchSize: number;
  readonly deleteTimeoutMs: number;
  readonly maxRetries: number;
  readonly deleteMaxFiles: number;
}

export const DEFAULT_DATA_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_DATA_RETENTION_BATCH_SIZE = 10;
export const DEFAULT_DATA_RETENTION_DELETE_TIMEOUT_MS = 60_000;
export const DEFAULT_DATA_RETENTION_MAX_RETRIES = 3;
export const DEFAULT_DATA_RETENTION_DELETE_MAX_FILES = 128;

/**
 * Shared data-retention option loader.
 *
 * The Node self-hosted server drives retention on its own interval loop, so
 * it reads `intervalMs` from env (the default, `interval: 'read'`). Cloudflare
 * Workers run retention once per Maintenance Worker cron tick, so they pass
 * `interval: 'default'` to pin `intervalMs` to the shared default without
 * reading an env binding that does not exist on the platform.
 *
 * `batchSize`, `deleteTimeoutMs`, `maxRetries`, and `deleteMaxFiles` are read
 * on both platforms.
 */
export interface LoadDataRetentionOptionsOptions {
  /**
   * `read` (default) reads intervalMs from env.
   * `default` pins intervalMs to the shared default (Cloudflare Maintenance cron).
   */
  readonly interval?: 'read' | 'default';
}

export function loadDataRetentionOptions(
  source: object,
  issues: string[],
  options: LoadDataRetentionOptionsOptions = {},
): DataRetentionOptions {
  const readInterval = options.interval ?? 'read';
  return {
    intervalMs:
      readInterval === 'read'
        ? nonNegativeInteger(
            source,
            'PROVON_DATA_RETENTION_INTERVAL_MS',
            DEFAULT_DATA_RETENTION_INTERVAL_MS,
            issues,
          )
        : DEFAULT_DATA_RETENTION_INTERVAL_MS,
    batchSize: positiveInteger(
      source,
      'PROVON_DATA_RETENTION_BATCH_SIZE',
      DEFAULT_DATA_RETENTION_BATCH_SIZE,
      issues,
    ),
    deleteTimeoutMs: positiveInteger(
      source,
      'PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS',
      DEFAULT_DATA_RETENTION_DELETE_TIMEOUT_MS,
      issues,
    ),
    maxRetries: nonNegativeInteger(
      source,
      'PROVON_DATA_RETENTION_MAX_RETRIES',
      DEFAULT_DATA_RETENTION_MAX_RETRIES,
      issues,
    ),
    deleteMaxFiles: positiveInteger(
      source,
      'PROVON_DATA_RETENTION_DELETE_MAX_FILES',
      DEFAULT_DATA_RETENTION_DELETE_MAX_FILES,
      issues,
    ),
  };
}
