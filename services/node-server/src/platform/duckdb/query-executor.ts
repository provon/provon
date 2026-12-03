import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { availableParallelism } from 'node:os';
import type { DuckDBConnection, DuckDBInstance, DuckDBValue } from '@duckdb/node-api';
import type {
  CompiledSqlQuery,
  TelemetryQueryExecutionOptions,
  TelemetryQueryExecutor,
} from '@provon/telemetry-store/sql/query-executor';

export interface DuckDBConnectionOptions {
  localPath: string;
  /**
   * Concurrent read connections. Defaults to the machine's parallelism, capped
   * because each connection costs memory and DuckDB already parallelises the
   * work inside a single query.
   */
  readConnections?: number;
}

export interface DuckDBExecutor extends TelemetryQueryExecutor {
  close(): Promise<void>;
}

type DuckDBNodeApiModule = typeof import('@duckdb/node-api');

export const DEFAULT_MAX_READ_CONNECTIONS = 4;

/**
 * DuckDB executor with separate read and write connections.
 *
 * DuckDB allows one writer and many concurrent readers over a single instance,
 * and readers observe a snapshot: an uncommitted write is invisible to them and
 * a committed one is visible immediately. Serializing everything onto one
 * connection therefore buys no safety — it only makes every read wait behind
 * whatever append or materialization happens to be running.
 *
 * Writes stay serialized on one connection, which DuckDB's single-writer model
 * requires. Reads are spread over a small pool.
 */
export function createDuckDBExecutor(opts: DuckDBConnectionOptions): DuckDBExecutor {
  const databasePath = normalizeLocalPath(opts.localPath);
  const readConnectionCount = normalizeReadConnections(opts.readConnections);
  let instance: Promise<DuckDBInstance> | null = null;
  let writeConnection: Promise<DuckDBConnection> | null = null;
  let readPool: Promise<ConnectionPool> | null = null;
  let writeTail: Promise<unknown> = Promise.resolve();
  let closed = false;

  async function ensureInstance(): Promise<DuckDBInstance> {
    if (closed) throw new Error('DuckDB client is closed');
    if (!instance) {
      instance = (async () => {
        const { DuckDBInstance } = await loadDuckDBNodeApi();
        if (databasePath === ':memory:') return DuckDBInstance.fromCache(databasePath);
        await mkdir(dirname(databasePath), { recursive: true });
        return DuckDBInstance.create(databasePath);
      })();
    }
    return instance;
  }

  async function ensureWriteConnection(): Promise<DuckDBConnection> {
    if (closed) throw new Error('DuckDB client is closed');
    writeConnection ??= ensureInstance().then((created) => created.connect());
    return writeConnection;
  }

  async function ensureReadPool(): Promise<ConnectionPool> {
    if (closed) throw new Error('DuckDB client is closed');
    readPool ??= (async () => {
      const created = await ensureInstance();
      const connections = await Promise.all(
        Array.from({ length: readConnectionCount }, () => created.connect()),
      );
      return new ConnectionPool(connections);
    })();
    return readPool;
  }

  /** Serializes writes; DuckDB permits only one writer at a time. */
  async function enqueueWrite<T>(
    fn: () => Promise<T>,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<T> {
    throwIfAborted(options?.signal);
    const run = writeTail.then(
      () => {
        throwIfAborted(options?.signal);
        return fn();
      },
      () => {
        throwIfAborted(options?.signal);
        return fn();
      },
    );
    writeTail = run.catch(() => undefined);
    return run;
  }

  async function executeOnConnection<T = Record<string, unknown>>(
    client: DuckDBConnection,
    query: CompiledSqlQuery,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<{ rows: T[] }> {
    throwIfAborted(options?.signal);
    const { sql, params } = toDuckDBQuery(query);
    // Cancellation has to reach DuckDB itself. Without interrupt() an abandoned
    // request keeps its connection busy until the query finishes on its own.
    const reader = await withInterruptOnAbort(client, options?.signal, () =>
      client.runAndReadAll(sql, params),
    );
    throwIfAborted(options?.signal);
    return { rows: reader.getRowObjectsJS() as T[] };
  }

  return {
    async execute<T = Record<string, unknown>>(
      query: CompiledSqlQuery,
      options?: TelemetryQueryExecutionOptions,
    ): Promise<{ rows: T[] }> {
      if (!isReadOnlyStatement(query.sql)) {
        return enqueueWrite(async () => {
          const client = await ensureWriteConnection();
          return executeOnConnection<T>(client, query, options);
        }, options);
      }
      throwIfAborted(options?.signal);
      const pool = await ensureReadPool();
      return pool.withConnection((client) => executeOnConnection<T>(client, query, options));
    },
    async transaction<T>(fn: (executor: TelemetryQueryExecutor) => Promise<T>): Promise<T> {
      return enqueueWrite(async () => {
        const client = await ensureWriteConnection();
        await client.runAndReadAll('BEGIN TRANSACTION');
        // Statements inside a transaction must all run on the connection that
        // owns it, so this executor never routes them to the read pool.
        const txExecutor: TelemetryQueryExecutor = {
          execute: (query, options) => executeOnConnection(client, query, options),
        };
        try {
          const result = await fn(txExecutor);
          await client.runAndReadAll('COMMIT');
          return result;
        } catch (err) {
          await client.runAndReadAll('ROLLBACK').catch(() => undefined);
          throw err;
        }
      });
    },
    async close(): Promise<void> {
      closed = true;
      await writeTail.catch(() => undefined);
      if (readPool) {
        const pool = await readPool.catch(() => null);
        pool?.closeAll();
      }
      if (writeConnection) {
        const connection = await writeConnection.catch(() => null);
        connection?.closeSync();
      }
      if (instance) {
        const created = await instance.catch(() => null);
        created?.closeSync();
      }
    },
  };
}

/** Hands out read connections, queueing callers when all are busy. */
class ConnectionPool {
  private readonly idle: DuckDBConnection[];
  private readonly waiting: ((connection: DuckDBConnection) => void)[] = [];

  constructor(connections: DuckDBConnection[]) {
    this.idle = [...connections];
  }

  async withConnection<T>(fn: (connection: DuckDBConnection) => Promise<T>): Promise<T> {
    const connection = await this.acquire();
    try {
      return await fn(connection);
    } finally {
      this.release(connection);
    }
  }

  closeAll(): void {
    for (const connection of this.idle.splice(0)) connection.closeSync();
  }

  private acquire(): Promise<DuckDBConnection> {
    const available = this.idle.pop();
    if (available) return Promise.resolve(available);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(connection: DuckDBConnection): void {
    const next = this.waiting.shift();
    if (next) next(connection);
    else this.idle.push(connection);
  }
}

/**
 * Whether a statement only reads, and may therefore run on the read pool.
 *
 * The bias is deliberate: a read misrouted to the write connection merely waits
 * its turn, while a write misrouted to the read pool would escape the
 * single-writer serialization DuckDB needs. So anything not provably read-only
 * is treated as a write — including `WITH ... INSERT` and `WITH ... DELETE`,
 * which the trace-summary materializer emits and which a naive prefix check
 * would happily send to a reader.
 */
export function isReadOnlyStatement(sql: string): boolean {
  const normalized = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .toLowerCase();
  if (!/^\s*(select|with)\b/.test(normalized)) return false;
  return !/\b(insert|update|delete|create|drop|alter|attach|detach|copy|truncate|replace|vacuum|checkpoint|begin|commit|rollback|pragma|install|load|export|import|set)\b/.test(
    normalized,
  );
}

function normalizeReadConnections(value: number | undefined): number {
  if (value !== undefined && Number.isInteger(value) && value > 0) return value;
  return Math.max(1, Math.min(DEFAULT_MAX_READ_CONNECTIONS, availableParallelism()));
}

/**
 * Runs `operation`, interrupting the connection if the caller aborts.
 *
 * `interrupt()` cancels whatever that connection is currently executing, so the
 * listener is removed as soon as the query settles — otherwise a later abort
 * would cancel an unrelated query that has since been handed the connection.
 */
async function withInterruptOnAbort<T>(
  connection: DuckDBConnection,
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!signal) return operation();
  const interrupt = () => connection.interrupt();
  signal.addEventListener('abort', interrupt, { once: true });
  try {
    return await operation();
  } finally {
    signal.removeEventListener('abort', interrupt);
  }
}

function toDuckDBQuery(query: CompiledSqlQuery): { sql: string; params: DuckDBValue[] } {
  return {
    sql: toDuckDBNativePlaceholders(query.sql, query.params.length),
    params: (query.params ?? []).map(toDuckDBValue) as DuckDBValue[],
  };
}

function toDuckDBNativePlaceholders(sql: string, paramCount: number): string {
  if (!/\$\d+/.test(sql)) return sql;

  let highestIndex = 0;
  const converted = sql.replace(/\$(\d+)/g, (_match, rawIndex: string) => {
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 1 || index > paramCount) {
      throw new Error(`Compiled SQL contains an invalid parameter placeholder: $${rawIndex}`);
    }
    highestIndex = Math.max(highestIndex, index);
    return '?';
  });
  if (highestIndex < paramCount) {
    throw new Error('Compiled SQL contains fewer placeholders than parameters');
  }
  return converted;
}

function toDuckDBValue(value: unknown): DuckDBValue {
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new Error(`DuckDB integer parameter is outside the safe integer range: ${value}`);
  }
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) > 2_147_483_647) {
    return BigInt(value);
  }
  return value as DuckDBValue;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('DuckDB query aborted');
  error.name = 'AbortError';
  throw error;
}

function normalizeLocalPath(path: string): string {
  if (path.startsWith('duckdb:')) return path.slice('duckdb:'.length);
  if (path.startsWith('file:')) return path.slice('file:'.length);
  return path;
}

async function loadDuckDBNodeApi(): Promise<DuckDBNodeApiModule> {
  return import(/* @vite-ignore */ '@duckdb/node-api') as Promise<DuckDBNodeApiModule>;
}
