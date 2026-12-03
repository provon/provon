import { drizzle as drizzleD1 } from 'drizzle-orm/d1';
import * as meteringSchema from '@provon/metering-store/schema/index';
import type { MeteringDb } from '@provon/metering-store/db/metering-db';

export interface WorkerMeteringDbBindings {
  PROVON_METERING_DB?: D1Database;
  PROVON_META_DB?: D1Database;
}

export function createWorkerMeteringDb(env: WorkerMeteringDbBindings): MeteringDb {
  if (!env.PROVON_METERING_DB) {
    throw new Error(
      'Provon worker configuration is invalid: Missing required config: PROVON_METERING_DB',
    );
  }
  if (env.PROVON_METERING_DB === env.PROVON_META_DB) {
    throw new Error(
      'Provon worker configuration is invalid: PROVON_METERING_DB must be different from PROVON_META_DB',
    );
  }
  return drizzleD1(env.PROVON_METERING_DB, { schema: meteringSchema }) as unknown as MeteringDb;
}
