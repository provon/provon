import type { Client } from '@libsql/client';
import { drizzle as drizzleLibsql, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import type { SqliteDatabase } from './sqlite-database.js';
import * as schema from '../schema/index.js';

export const metaSchema = schema;
export type MetaSchema = typeof metaSchema;

/**
 * A driver-neutral Drizzle handle over every metadata table. Node constructs a
 * libSQL handle; Cloudflare Workers construct a native D1 handle.
 */
export type MetaDb = SqliteDatabase<MetaSchema>;
export type LibsqlMetaDb = LibSQLDatabase<MetaSchema>;

export function createMetaDb(client: Client): LibsqlMetaDb {
  return drizzleLibsql(client, { schema: metaSchema });
}

/**
 * Applies this package's migrations to a libSQL client. The migration handle and
 * the migrator come from the same drizzle declaration because both live here;
 * callers pass a client and a folder, never a database handle.
 */
export async function migrateMetaDb(client: Client, migrationsFolder: string): Promise<void> {
  await migrate(createMetaDb(client), { migrationsFolder });
}
