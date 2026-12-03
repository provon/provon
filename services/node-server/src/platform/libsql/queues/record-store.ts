import type { Client, InValue, Transaction } from '@libsql/client';
import { withLibsqlWriteTransaction } from '../client.js';

export interface SchedulableRecord {
  readonly status: 'pending' | 'in_progress' | 'dead_letter';
  readonly nextRunAt: number;
  readonly lockedUntil: number | null;
  readonly receipt: string | null;
  readonly completedAt: number | null;
  readonly updatedAt?: number;
}

export interface QueueRecordTransaction<TRecord extends SchedulableRecord> {
  read(key: string): Promise<TRecord | null>;
  readMany(keys: readonly string[]): Promise<TRecord[]>;
  write(record: TRecord): Promise<void>;
  /** Upsert a batch in one statement; a per-record loop costs a round trip each. */
  writeMany(records: readonly TRecord[]): Promise<void>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;
  selectDue(input: { nowMs: number; max: number }): Promise<TRecord[]>;
  /**
   * Count pending and in-flight records in one scope without reading payloads.
   * Served by the `(scope, status)` index, so an admission check costs the same
   * whether the queue holds ten records or a million.
   */
  countLive(scope: string): Promise<number>;
  /** Delete completed records in one statement via the `(status, completed_at)` index. */
  deleteCompletedBefore(expiresBeforeMs: number): Promise<number>;
}

interface PersistedQueueRecord {
  readonly key: string;
  readonly scope: string | null;
  readonly payloadVersion: number;
  readonly payload: string;
  readonly status: SchedulableRecord['status'];
  readonly nextRunAt: number;
  readonly lockedUntil: number | null;
  readonly receipt: string | null;
  readonly completedAt: number | null;
  readonly updatedAt: number;
  readonly failureCode: string | null;
}

/**
 * Transactional JSON payload storage for one durable queue table.
 *
 * Scheduling fields and the admission scope are indexed as SQL columns;
 * domain-specific queue state stays in the JSON payload and remains owned by
 * the queue adapter. Anything a hot path has to filter, count or order by
 * therefore belongs in a column — reading payloads to answer those questions
 * would make the cost grow with the backlog.
 */
export class LibsqlQueueRecordStore<TRecord extends SchedulableRecord> {
  private readonly client: Client;
  private readonly tableName: string;
  private readonly queueName: string;
  private readonly parse: (raw: string) => TRecord | null;
  private readonly keyOf: (record: TRecord) => string;
  private readonly scopeOf: ((record: TRecord) => string) | undefined;
  private readonly payloadVersion: number;
  private readonly now: () => number;

  constructor(opts: {
    client: Client;
    tableName: string;
    queueName: string;
    parse: (raw: string) => TRecord | null;
    keyOf: (record: TRecord) => string;
    /**
     * Admission scope a record counts against, for queues that cap live work
     * per tenant. Omit it when the queue has no per-scope capacity rule.
     */
    scopeOf?: (record: TRecord) => string;
    payloadVersion?: number;
    now?: () => number;
  }) {
    assertSqlIdentifier(opts.tableName);
    this.client = opts.client;
    this.tableName = opts.tableName;
    this.queueName = opts.queueName;
    this.parse = opts.parse;
    this.keyOf = opts.keyOf;
    this.scopeOf = opts.scopeOf;
    this.payloadVersion = opts.payloadVersion ?? 1;
    this.now = opts.now ?? (() => Date.now());
  }

  transaction<T>(operation: (store: QueueRecordTransaction<TRecord>) => Promise<T>): Promise<T> {
    return withLibsqlWriteTransaction(this.client, (transaction) =>
      operation(new TransactionStore(this, transaction)),
    );
  }

  parseRecord(record: PersistedQueueRecord | null): TRecord | null {
    if (!record) return null;
    if (record.payloadVersion !== this.payloadVersion) return null;
    try {
      return this.parse(record.payload);
    } catch {
      return null;
    }
  }

  toRecord(record: TRecord): PersistedQueueRecord {
    return {
      key: this.keyOf(record),
      scope: this.scopeOf?.(record) ?? null,
      payloadVersion: this.payloadVersion,
      payload: JSON.stringify(record),
      status: record.status,
      nextRunAt: record.nextRunAt,
      lockedUntil: record.lockedUntil,
      receipt: record.receipt,
      completedAt: record.completedAt,
      updatedAt: record.updatedAt ?? this.now(),
      failureCode: null,
    };
  }

  get table(): string {
    return this.tableName;
  }

  invalidRecordReason(record: PersistedQueueRecord): string {
    return record.payloadVersion === this.payloadVersion
      ? `Invalid ${this.queueName} queue record: ${record.key}`
      : `Unsupported ${this.queueName} payload version ${record.payloadVersion}: ${record.key}`;
  }

  timestamp(): number {
    return this.now();
  }
}

class TransactionStore<
  TRecord extends SchedulableRecord,
> implements QueueRecordTransaction<TRecord> {
  constructor(
    private readonly owner: LibsqlQueueRecordStore<TRecord>,
    private readonly transaction: Transaction,
  ) {}

  async read(key: string): Promise<TRecord | null> {
    const result = await this.transaction.execute({
      sql: `${QUEUE_SELECT} FROM ${this.owner.table} WHERE record_key = ? LIMIT 1`,
      args: [key],
    });
    return this.parseOne(result.rows[0] ? persistedQueueRecord(result.rows[0]) : null);
  }

  async readMany(keys: readonly string[]): Promise<TRecord[]> {
    const uniqueKeys = [...new Set(keys)];
    if (uniqueKeys.length === 0) return [];
    const result = await this.transaction.execute({
      sql: `${QUEUE_SELECT} FROM ${this.owner.table}
        WHERE record_key IN (${placeholders(uniqueKeys.length)})`,
      args: uniqueKeys,
    });
    return this.parseMany(result.rows.map(persistedQueueRecord));
  }

  async writeMany(records: readonly TRecord[]): Promise<void> {
    if (records.length === 0) return;
    const persisted = records.map((record) => this.owner.toRecord(record));
    await this.transaction.execute({
      sql: `INSERT INTO ${this.owner.table} (
          record_key, scope, payload_version, payload, status, next_run_at, locked_until,
          receipt, completed_at, updated_at, failure_code, failure_message
        ) VALUES ${persisted.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)').join(', ')}
        ON CONFLICT (record_key) DO UPDATE SET
          scope = excluded.scope,
          payload_version = excluded.payload_version,
          payload = excluded.payload,
          status = excluded.status,
          next_run_at = excluded.next_run_at,
          locked_until = excluded.locked_until,
          receipt = excluded.receipt,
          completed_at = excluded.completed_at,
          updated_at = excluded.updated_at,
          failure_code = NULL,
          failure_message = NULL`,
      args: persisted.flatMap((record) => [
        record.key,
        record.scope,
        record.payloadVersion,
        record.payload,
        record.status,
        record.nextRunAt,
        record.lockedUntil,
        record.receipt,
        record.completedAt,
        record.updatedAt,
      ]),
    });
  }

  async write(record: TRecord): Promise<void> {
    const persisted = this.owner.toRecord(record);
    await this.transaction.execute({
      sql: `INSERT INTO ${this.owner.table} (
          record_key, scope, payload_version, payload, status, next_run_at, locked_until,
          receipt, completed_at, updated_at, failure_code, failure_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT (record_key) DO UPDATE SET
          scope = excluded.scope,
          payload_version = excluded.payload_version,
          payload = excluded.payload,
          status = excluded.status,
          next_run_at = excluded.next_run_at,
          locked_until = excluded.locked_until,
          receipt = excluded.receipt,
          completed_at = excluded.completed_at,
          updated_at = excluded.updated_at,
          failure_code = NULL,
          failure_message = NULL`,
      args: [
        persisted.key,
        persisted.scope,
        persisted.payloadVersion,
        persisted.payload,
        persisted.status,
        persisted.nextRunAt,
        persisted.lockedUntil,
        persisted.receipt,
        persisted.completedAt,
        persisted.updatedAt,
      ],
    });
  }

  async delete(key: string): Promise<void> {
    await this.transaction.execute({
      sql: `DELETE FROM ${this.owner.table} WHERE record_key = ?`,
      args: [key],
    });
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    const uniqueKeys = [...new Set(keys)];
    if (uniqueKeys.length === 0) return;
    await this.transaction.execute({
      sql: `DELETE FROM ${this.owner.table}
        WHERE record_key IN (${placeholders(uniqueKeys.length)})`,
      args: uniqueKeys,
    });
  }

  async selectDue(input: { nowMs: number; max: number }): Promise<TRecord[]> {
    const result = await this.transaction.execute({
      sql: `${QUEUE_SELECT} FROM ${this.owner.table}
        WHERE (status = 'pending' AND next_run_at <= ?)
          OR (status = 'in_progress' AND locked_until IS NOT NULL AND locked_until <= ?)
        ORDER BY next_run_at, record_key
        LIMIT ?`,
      args: [input.nowMs, input.nowMs, input.max],
    });
    return this.parseMany(result.rows.map(persistedQueueRecord));
  }

  async countLive(scope: string): Promise<number> {
    const result = await this.transaction.execute({
      sql: `SELECT count(*) AS live_records
        FROM ${this.owner.table}
        WHERE scope = ? AND status IN ('pending', 'in_progress')`,
      args: [scope],
    });
    return Number(result.rows[0]?.live_records ?? 0);
  }

  async deleteCompletedBefore(expiresBeforeMs: number): Promise<number> {
    const result = await this.transaction.execute({
      sql: `DELETE FROM ${this.owner.table}
        WHERE status = 'dead_letter'
          AND completed_at IS NOT NULL
          AND completed_at <= ?`,
      args: [expiresBeforeMs],
    });
    return Number(result.rowsAffected ?? 0);
  }

  private async parseMany(records: PersistedQueueRecord[]): Promise<TRecord[]> {
    const parsed: TRecord[] = [];
    for (const record of records) {
      const value = await this.parseOne(record);
      if (value) parsed.push(value);
    }
    return parsed;
  }

  private async parseOne(record: PersistedQueueRecord | null): Promise<TRecord | null> {
    if (!record) return null;
    const parsed = this.owner.parseRecord(record);
    if (parsed) return parsed;
    if (record.failureCode !== 'unsupported_payload') {
      const now = this.owner.timestamp();
      await this.transaction.execute({
        sql: `UPDATE ${this.owner.table}
          SET status = 'dead_letter',
            locked_until = NULL,
            receipt = NULL,
            completed_at = ?,
            updated_at = ?,
            failure_code = 'unsupported_payload',
            failure_message = ?
          WHERE record_key = ?`,
        args: [now, now, this.owner.invalidRecordReason(record), record.key],
      });
    }
    return null;
  }
}

const QUEUE_SELECT = `SELECT record_key, scope, payload_version, payload, status, next_run_at,
  locked_until, receipt, completed_at, updated_at, failure_code`;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function persistedQueueRecord(row: Record<string, InValue>): PersistedQueueRecord {
  const status = String(row.status);
  if (!isQueueRecordStatus(status)) throw new Error(`Invalid queue record status: ${status}`);
  return {
    key: String(row.record_key),
    scope: row.scope === null ? null : String(row.scope),
    payloadVersion: Number(row.payload_version),
    payload: String(row.payload),
    status,
    nextRunAt: Number(row.next_run_at),
    lockedUntil: row.locked_until === null ? null : Number(row.locked_until),
    receipt: row.receipt === null ? null : String(row.receipt),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
    updatedAt: Number(row.updated_at),
    failureCode: row.failure_code === null ? null : String(row.failure_code),
  };
}

function assertSqlIdentifier(value: string): void {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid SQL identifier: ${value}`);
  }
}

export function exponentialRetryDelayMs(attempts: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** Math.max(0, attempts - 1), maxMs);
}

export function isQueueRecordStatus(value: unknown): value is SchedulableRecord['status'] {
  return value === 'pending' || value === 'in_progress' || value === 'dead_letter';
}
