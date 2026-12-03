import type { BatchItem, BatchResponse } from 'drizzle-orm/batch';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

/**
 * Async Drizzle SQLite capabilities implemented by both the libSQL and
 * Cloudflare D1 drivers. This is a structural capability type, not a third-party
 * client protocol: runtime entrypoints retain their concrete driver handles.
 */
export type SqliteDatabase<TSchema extends Record<string, unknown>> = BaseSQLiteDatabase<
  'async',
  unknown,
  TSchema
> & {
  batch<U extends BatchItem<'sqlite'>, T extends Readonly<[U, ...U[]]>>(
    batch: T,
  ): Promise<BatchResponse<T>>;
};
