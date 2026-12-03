import type { Client } from '@libsql/client';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { applyMeteringDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/metering.js';

/**
 * The demo seed writes product records and usage facts directly. It never
 * enqueues background work or serves Gateway traffic, so the jobs and Gateway
 * runtime databases are intentionally not created here.
 */
export async function applyDemoDatabaseMigrations(
  metaClient: Client,
  meteringClient: Client,
): Promise<void> {
  await Promise.all([applyMetaDbMigrations(metaClient), applyMeteringDbMigrations(meteringClient)]);
}
