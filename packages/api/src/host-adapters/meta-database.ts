import type { SqlExecutor } from '@provon/meta-store/sql/executor';

/**
 * Deployment-owned Drizzle database passed opaquely through API assembly.
 * Concrete persistence adapters are the only code that should narrow this type.
 */
export type MetaDatabase = unknown;

/**
 * Metadata database resources required by API-owned auth and control services.
 */
export interface MetaDatabaseConnection {
  readonly drizzle: MetaDatabase;
  readonly sql: SqlExecutor;
}
