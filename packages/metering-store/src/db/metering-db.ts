import type { Client } from '@libsql/client';
import { drizzle as drizzleLibsql, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import type { SqliteDatabase } from './sqlite-database.js';
import * as schema from '../schema/index.js';

export const meteringSchema = schema;
export type MeteringSchema = typeof meteringSchema;

/**
 * A driver-neutral Drizzle handle over every metering table. Node constructs a
 * libSQL handle; the Cloudflare entrypoint constructs a native D1 handle.
 */
export type MeteringDb = SqliteDatabase<MeteringSchema>;
export type LibsqlMeteringDb = LibSQLDatabase<MeteringSchema>;

export function createMeteringDb(client: Client): LibsqlMeteringDb {
  return drizzleLibsql(client, { schema: meteringSchema });
}

/**
 * Applies this package's migrations to a libSQL client. The migration handle and
 * the migrator come from the same drizzle declaration because both live here;
 * callers pass a client and a folder, never a database handle.
 */
export async function migrateMeteringDb(client: Client, migrationsFolder: string): Promise<void> {
  await migrate(createMeteringDb(client), { migrationsFolder });
}
