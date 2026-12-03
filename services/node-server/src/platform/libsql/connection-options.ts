import type { SqlExecutor } from '@provon/meta-store/sql/executor';

export interface ConfigureSqliteConnectionOptions {
  /**
   * Wait for short-lived writer locks instead of immediately surfacing
   * SQLITE_BUSY. Set to 0 to leave the backend default unchanged.
   */
  readonly busyTimeoutMs?: number;
  /** Enable WAL for local SQLite/libSQL files when the backend supports it. */
  readonly enableWal?: boolean;
  /** Surface unsupported PRAGMAs instead of tolerating remote libSQL backends. */
  readonly strict?: boolean;
}

const DEFAULT_BUSY_TIMEOUT_MS = 10_000;

/**
 * Configure SQLite/libSQL connection-level pragmas for Node runtime metadata DBs.
 */
export async function configureSqliteConnection(
  client: SqlExecutor,
  opts: ConfigureSqliteConnectionOptions = {},
): Promise<void> {
  await client.execute('PRAGMA foreign_keys = ON');

  const busyTimeoutMs = opts.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
  if (busyTimeoutMs > 0) {
    await executePragma(client, `PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`, opts.strict);
  }

  if (opts.enableWal ?? true) {
    await executePragma(client, 'PRAGMA journal_mode = WAL', opts.strict);
  }
}

async function executePragma(client: SqlExecutor, sql: string, strict = false): Promise<void> {
  try {
    await client.execute(sql);
  } catch (error) {
    if (strict) throw error;
    // Remote libSQL-compatible backends may not support local SQLite pragmas.
  }
}
