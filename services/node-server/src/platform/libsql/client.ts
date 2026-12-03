import type {
  Client,
  InArgs,
  InStatement,
  Replicated,
  ResultSet,
  Transaction,
  TransactionMode,
} from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import {
  configureSqliteConnection,
  type ConfigureSqliteConnectionOptions,
} from './connection-options.js';

export interface CoordinateSqliteClientOptions extends ConfigureSqliteConnectionOptions {
  readonly busyRetryAttempts?: number;
  readonly busyRetryBaseDelayMs?: number;
  readonly busyRetryMaxDelayMs?: number;
}

const DEFAULT_BUSY_RETRY_ATTEMPTS = 4;
const DEFAULT_BUSY_RETRY_BASE_DELAY_MS = 25;
const DEFAULT_BUSY_RETRY_MAX_DELAY_MS = 250;
const DEFAULT_COORDINATED_BUSY_TIMEOUT_MS = 1_000;

/**
 * Prepares the Node metadata client for SQLite's single-writer model.
 *
 * Local interactive transactions are isolated from all other operations on
 * the client. This keeps libSQL from opening a second writer connection while
 * a Drizzle transaction is awaiting its next statement.
 */
export async function coordinateSqliteClient(
  client: Client,
  opts: CoordinateSqliteClientOptions = {},
): Promise<Client> {
  if (client.protocol !== 'file') {
    await configureSqliteConnection(client as unknown as SqlExecutor, opts);
    return client;
  }

  const coordinated = new CoordinatedSqliteClient(client, opts);
  try {
    await coordinated.initialize();
    return coordinated;
  } catch (error) {
    client.close();
    throw error;
  }
}

class CoordinatedSqliteClient implements Client {
  private readonly gate = new ExclusiveGate();
  private readonly retryAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private connectionConfigured = false;
  private walConfigured = false;

  constructor(
    private readonly client: Client,
    private readonly options: CoordinateSqliteClientOptions,
  ) {
    this.retryAttempts = positiveInteger(options.busyRetryAttempts, DEFAULT_BUSY_RETRY_ATTEMPTS);
    this.retryBaseDelayMs = nonNegativeInteger(
      options.busyRetryBaseDelayMs,
      DEFAULT_BUSY_RETRY_BASE_DELAY_MS,
    );
    this.retryMaxDelayMs = Math.max(
      this.retryBaseDelayMs,
      nonNegativeInteger(options.busyRetryMaxDelayMs, DEFAULT_BUSY_RETRY_MAX_DELAY_MS),
    );
  }

  get closed(): boolean {
    return this.client.closed;
  }

  get protocol(): string {
    return this.client.protocol;
  }

  async initialize(): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
    });
  }

  execute(stmt: InStatement): Promise<ResultSet>;
  execute(sql: string, args?: InArgs): Promise<ResultSet>;
  execute(stmtOrSql: InStatement, args?: InArgs): Promise<ResultSet> {
    return this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
      return this.retryBusy(() =>
        typeof stmtOrSql === 'string'
          ? this.client.execute(stmtOrSql, args)
          : this.client.execute(stmtOrSql),
      );
    });
  }

  batch(
    statements: Array<InStatement | [string, InArgs?]>,
    mode?: TransactionMode,
  ): Promise<Array<ResultSet>> {
    return this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
      return this.retryBusy(() =>
        mode === undefined ? this.client.batch(statements) : this.client.batch(statements, mode),
      );
    });
  }

  migrate(statements: Array<InStatement>): Promise<Array<ResultSet>> {
    return this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
      return this.retryBusy(() => this.client.migrate(statements));
    });
  }

  async transaction(mode: TransactionMode = 'write'): Promise<Transaction> {
    const release = await this.gate.acquire();
    try {
      await this.ensureConnectionConfigured();
      const transaction = await this.retryBusy(() => this.client.transaction(mode));
      // The local libSQL client detaches the transaction connection and lazily
      // opens a new main connection for the next non-transactional operation.
      this.connectionConfigured = false;
      return new CoordinatedTransaction(transaction, release);
    } catch (error) {
      release();
      throw error;
    }
  }

  executeMultiple(sql: string): Promise<void> {
    return this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
      await this.client.executeMultiple(sql);
    });
  }

  sync(): Promise<Replicated> {
    return this.runExclusive(async () => {
      await this.ensureConnectionConfigured();
      return this.client.sync();
    });
  }

  close(): void {
    this.client.close();
  }

  reconnect(): void {
    this.client.reconnect();
    this.connectionConfigured = false;
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.gate.acquire();
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async ensureConnectionConfigured(): Promise<void> {
    if (this.connectionConfigured) return;
    await configureSqliteConnection(this.client as unknown as SqlExecutor, {
      busyTimeoutMs: this.options.busyTimeoutMs ?? DEFAULT_COORDINATED_BUSY_TIMEOUT_MS,
      enableWal: !this.walConfigured && (this.options.enableWal ?? true),
      strict: true,
    });
    this.connectionConfigured = true;
    this.walConfigured = true;
  }

  private async retryBusy<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!isSqliteBusyError(error) || attempt >= this.retryAttempts) throw error;
        await sleep(this.retryDelayMs(attempt));
      }
    }
  }

  private retryDelayMs(attempt: number): number {
    const exponential = Math.min(
      this.retryBaseDelayMs * 2 ** Math.max(0, attempt - 1),
      this.retryMaxDelayMs,
    );
    return Math.floor(exponential / 2 + Math.random() * (exponential / 2));
  }
}

class CoordinatedTransaction implements Transaction {
  private released = false;

  constructor(
    private readonly transaction: Transaction,
    private readonly release: () => void,
  ) {}

  get closed(): boolean {
    return this.transaction.closed;
  }

  execute(statement: InStatement): Promise<ResultSet> {
    return this.transaction.execute(statement);
  }

  batch(statements: Array<InStatement>): Promise<Array<ResultSet>> {
    return this.transaction.batch(statements);
  }

  executeMultiple(sql: string): Promise<void> {
    return this.transaction.executeMultiple(sql);
  }

  async rollback(): Promise<void> {
    try {
      await this.transaction.rollback();
    } finally {
      this.finish();
    }
  }

  async commit(): Promise<void> {
    await this.transaction.commit();
    this.finish();
  }

  close(): void {
    try {
      this.transaction.close();
    } finally {
      this.finish();
    }
  }

  private finish(): void {
    if (this.released) return;
    this.released = true;
    this.release();
  }
}

class ExclusiveGate {
  private tail: Promise<void> = Promise.resolve();

  async acquire(): Promise<() => void> {
    const previous = this.tail;
    let resolveTicket: () => void = () => undefined;
    const ticket = new Promise<void>((resolve) => {
      resolveTicket = resolve;
    });
    this.tail = previous.then(
      () => ticket,
      () => ticket,
    );
    await previous.catch(() => undefined);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      resolveTicket();
    };
  }
}

export function isSqliteBusyError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { code?: unknown; rawCode?: unknown; cause?: unknown };
    if (
      (typeof candidate.code === 'string' && candidate.code.startsWith('SQLITE_BUSY')) ||
      (typeof candidate.rawCode === 'number' && (candidate.rawCode & 0xff) === 5)
    ) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

export async function withLibsqlWriteTransaction<T>(
  client: Client,
  operation: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const transaction = await client.transaction('write');
    try {
      const result = await operation(transaction);
      await transaction.commit();
      return result;
    } catch (error) {
      if (!transaction.closed) await transaction.rollback().catch(() => undefined);
      if (!isSqliteBusyError(error) || attempt >= 5) throw error;
      await sleep(Math.min(25 * 2 ** (attempt - 1), 250));
    } finally {
      if (!transaction.closed) transaction.close();
    }
  }
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
