import type { Client } from '@libsql/client';
import { drizzle as drizzleLibsql, type LibSQLDatabase } from 'drizzle-orm/libsql';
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
