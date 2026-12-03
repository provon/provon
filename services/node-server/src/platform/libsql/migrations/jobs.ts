import type { Client, Transaction } from '@libsql/client';
import { withLibsqlWriteTransaction } from '../client.js';

const MIGRATIONS_TABLE = 'jobs_schema_migrations';

const QUEUE_TABLES = [
  'ingest_jobs',
  'gateway_telemetry_jobs',
  'telemetry_summary_jobs',
  'conversation_analysis_jobs',
] as const;

interface JobsMigration {
  readonly version: number;
  readonly name: string;
  apply(transaction: Transaction): Promise<void>;
}

const migrations: readonly JobsMigration[] = [
  {
    version: 1,
    name: 'create_job_queues',
    apply: createJobQueues,
  },
];

/**
 * Schema for the jobs database: the durable queues that carry background work.
 *
 * Everything here is a transient work item. A job is either waiting, leased, or
 * dead-lettered; none of it is a record of anything. That makes this the one
 * Provon database that can be rebuilt from empty — at the cost of dropping
 * whatever work was still queued.
 *
 * Queues live apart from the metadata database so that ingestion backlog cannot
 * contend with metadata-database requests on SQLite's single writer. The tradeoff:
 * a job can no longer be enqueued in the same transaction as the metadata write
 * that triggered it. Provon never relied on that — queue writes have always
 * opened their own transaction — but code that needs the guarantee in future
 * has to use an outbox row in the metadata database, or dispatch after commit.
 *
 * The four queues share this database rather than splitting one per domain.
 * Their domain boundaries are already enforced by separate ports, tables, and
 * adapters; a shared file changes none of that. Physical separation buys writer
 * isolation, and these background queues have no contention worth separating.
 */
export async function applyJobsDbMigrations(client: Client): Promise<void> {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `);

  for (const migration of migrations) {
    await withLibsqlWriteTransaction(client, async (transaction) => {
      const applied = await transaction.execute({
        sql: `SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE version = ? LIMIT 1`,
        args: [migration.version],
      });
      if (applied.rows.length > 0) return;
      await migration.apply(transaction);
      await transaction.execute({
        sql: `INSERT INTO ${MIGRATIONS_TABLE} (version, name, applied_at) VALUES (?, ?, ?)`,
        args: [migration.version, migration.name, Date.now()],
      });
    });
  }
}

async function createJobQueues(transaction: Transaction): Promise<void> {
  for (const tableName of QUEUE_TABLES) {
    await transaction.execute(queueTableSql(tableName));
    await transaction.execute(
      `CREATE INDEX IF NOT EXISTS idx_${tableName}_due
        ON ${tableName} (status, next_run_at, locked_until)`,
    );
    await transaction.execute(
      `CREATE INDEX IF NOT EXISTS idx_${tableName}_completed
        ON ${tableName} (status, completed_at)`,
    );
    // Admission checks count live records in one scope. Without this index the
    // count degrades to a scan, which is what the producer path must never pay.
    await transaction.execute(
      `CREATE INDEX IF NOT EXISTS idx_${tableName}_scope
        ON ${tableName} (scope, status)`,
    );
  }
}

function queueTableSql(tableName: string): string {
  return `
    CREATE TABLE IF NOT EXISTS ${tableName} (
      record_key TEXT PRIMARY KEY,
      scope TEXT,
      payload_version INTEGER NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'dead_letter')),
      next_run_at INTEGER NOT NULL,
      locked_until INTEGER,
      receipt TEXT,
      completed_at INTEGER,
      updated_at INTEGER NOT NULL,
      failure_code TEXT,
      failure_message TEXT
    )
  `;
}
