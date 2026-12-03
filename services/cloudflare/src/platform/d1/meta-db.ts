import { drizzle as drizzleD1, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { workerQuerySchema, type WorkerQuerySchema } from '@provon/meta-store/schema/worker-query';

export interface WorkerMetaDbBindings {
  PROVON_META_DB?: D1Database;
}

export type WorkerMetaDb = DrizzleD1Database<WorkerQuerySchema>;

export function createWorkerMetaDb(env: WorkerMetaDbBindings): MetaDb {
  if (!env.PROVON_META_DB) {
    throw new Error(
      'Provon worker configuration is invalid: Missing required config: PROVON_META_DB',
    );
  }
  const db = drizzleD1(env.PROVON_META_DB, { schema: workerQuerySchema });
  // The runtime imports only the tables required by Drizzle's relational query
  // API to keep the Worker bundle small. Query-builder stores bring their own
  // table objects, so widening the visible schema here does not change the D1
  // driver or create a libSQL compatibility facade.
  return db as unknown as MetaDb;
}
