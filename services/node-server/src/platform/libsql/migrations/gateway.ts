import type { Client, Transaction } from '@libsql/client';
import { withLibsqlWriteTransaction } from '../client.js';

const MIGRATIONS_TABLE = 'gateway_schema_migrations';

interface GatewayMigration {
  readonly version: number;
  readonly name: string;
  apply(transaction: Transaction): Promise<void>;
}

const migrations: readonly GatewayMigration[] = [
  {
    version: 1,
    name: 'create_gateway_runtime_state',
    apply: createGatewayRuntimeState,
  },
];

/**
 * Schema for the Gateway runtime state database.
 *
 * This holds what the Gateway needs to decide whether the next request is
 * allowed: rate-limit windows and their in-flight reservations. It is written
 * on the request path, which is why it does not share a writer with the
 * metadata database or with background queues.
 */
export async function applyGatewayDbMigrations(client: Client): Promise<void> {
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

async function createGatewayRuntimeState(transaction: Transaction): Promise<void> {
  await transaction.execute(`
    CREATE TABLE IF NOT EXISTS gateway_usage_state (
      state_key TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
}
