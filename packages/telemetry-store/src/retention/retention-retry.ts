import type { TelemetryQueryExecutor } from '../sql/query-executor.js';

export type DuckDBErrorClassification = 'retryable' | 'fatal' | 'non-retryable';

/**
 * Maximum number of retries for a retryable error (retries after the initial failure).
 */
export const RETRY_MAX_ATTEMPTS = 3;

/**
 * Maximum number of retries on the rebuilt connection after a fatal error.
 */
export const FATAL_REBUILD_MAX_RETRIES = 1;

const FATAL_PATTERNS: readonly RegExp[] = [
  /database has been invalidated/i,
  /failed to delete all rows from index/i,
  /\bfatal\b/i,
  /corrupt/i,
  /invalid input error.*index/i,
  /index.*invalid input error/i,
];

const RETRYABLE_PATTERNS: readonly RegExp[] = [
  /\block\b/i,
  /lockexception/i,
  /io\s*error/i,
  /\bdisk\b/i,
  /timeout/i,
  /abort\s*error/i,
  /connection\s*(reset|closed|lost|disconnect|interrupt)/i,
];

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error);
}

/**
 * Classify a DuckDB error.
 * - fatal: database has been invalidated, Failed to delete all rows from index,
 *   FATAL Error, corrupt, Invalid Input Error (index-related)
 * - retryable: lock, LockException, IOError, disk, timeout, AbortError, transient
 *   connection drops (reset / closed / lost / disconnect / interrupt)
 * - non-retryable: Syntax Error, Binder Error, type mismatch, Constraint Error
 *   (non-index)
 *
 * Match order: fatal patterns first, then retryable patterns, otherwise the
 * default non-retryable bucket.
 */
export function classifyDuckDBError(error: unknown): DuckDBErrorClassification {
  const message = extractErrorMessage(error);

  for (const pattern of FATAL_PATTERNS) {
    if (pattern.test(message)) return 'fatal';
  }

  for (const pattern of RETRYABLE_PATTERNS) {
    if (pattern.test(message)) return 'retryable';
  }

  return 'non-retryable';
}

/**
 * Backoff delay (ms) for retryable errors; exponential: 100ms → 400ms → 1600ms.
 * attempt starts at 0.
 */
export function retryBackoffMs(attempt: number): number {
  return 100 * 4 ** attempt;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A retention connection that supports rebuilding after a fatal failure.
 * This is an interface only; the concrete implementation is supplied by a
 * runtime entrypoint (node-server). The telemetry-store package defines the
 * interface and the helpers that consume it.
 */
export interface RetentionConnection {
  readonly executor: TelemetryQueryExecutor;
  /** Close the old connection and open a new one (including schema
   *  initialization). Returns the new executor. */
  rebuild(): Promise<TelemetryQueryExecutor>;
  /** Close the connection. */
  close(): Promise<void>;
}

/**
 * Try REINDEX on the connection to repair index consistency.
 * REINDEX is not available in DuckDB 1.5.3 (verified), so this function:
 * - attempts REINDEX and continues without throwing if it fails;
 * - does not rely on REINDEX: fatal recovery mainly depends on rebuilding the
 *   connection itself. DuckDB restores the database file automatically when it
 *   reopens it, so rebuilding the connection alone is sufficient.
 */
export async function attemptReindex(executor: TelemetryQueryExecutor): Promise<void> {
  try {
    await executor.execute({ sql: 'REINDEX', params: [] });
  } catch {
    // DuckDB has no REINDEX syntax; ignore silently.
  }
}

export interface RetentionOperationResult {
  status: 'success' | 'skipped_fatal';
  error?: Error;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Retention-operation executor with error classification.
 * Wraps one project's retention operation and applies a retry policy by error
 * class.
 *
 * Policy:
 * - non-retryable: throw immediately; do not retry.
 * - retryable: retry on the same connection with exponential backoff, up to
 *   RETRY_MAX_ATTEMPTS times.
 * - fatal: call connection.rebuild() and retry on the new connection up to
 *   FATAL_REBUILD_MAX_RETRIES times. If it still fails after rebuild, mark the
 *   project as needing manual intervention and skip it (no throw; returns the
 *   skipped status).
 */
export async function executeWithRetentionRetry(
  connection: RetentionConnection,
  operation: (executor: TelemetryQueryExecutor) => Promise<void>,
): Promise<RetentionOperationResult> {
  try {
    await operation(connection.executor);
    return { status: 'success' };
  } catch (error) {
    const classification = classifyDuckDBError(error);

    if (classification === 'non-retryable') {
      throw error;
    }

    if (classification === 'retryable') {
      let lastError = error;
      for (let attempt = 0; attempt < RETRY_MAX_ATTEMPTS; attempt += 1) {
        await sleep(retryBackoffMs(attempt));
        try {
          await operation(connection.executor);
          return { status: 'success' };
        } catch (retryError) {
          lastError = retryError;
        }
      }
      throw lastError;
    }

    // fatal: rebuild the connection, then retry on the new one.
    const rebuiltExecutor = await connection.rebuild();
    let lastError = error;
    for (let attempt = 0; attempt < FATAL_REBUILD_MAX_RETRIES; attempt += 1) {
      try {
        await operation(rebuiltExecutor);
        return { status: 'success' };
      } catch (retryError) {
        lastError = retryError;
      }
    }
    return { status: 'skipped_fatal', error: toError(lastError) };
  }
}
