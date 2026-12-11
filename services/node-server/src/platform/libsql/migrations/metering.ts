import type { Client } from '@libsql/client';
import { migrateMeteringDb } from '@provon/metering-store/db/metering-db';
import { resolvePackageMigrationsFolder } from './resolution.js';

export async function applyMeteringDbMigrations(client: Client): Promise<void> {
  const migrationsFolder = await resolveMeteringDbMigrationsFolder();
  await migrateMeteringDb(client, migrationsFolder);
}

export async function resolveMeteringDbMigrationsFolder(): Promise<string> {
  return resolvePackageMigrationsFolder({
    packageEntry: '@provon/metering-store/db/metering-db',
    relativeToPackageEntry: '../../drizzle',
    sourceCandidates: [new URL('../../../../../packages/metering-store/drizzle', import.meta.url)],
    label: '@provon/metering-store Drizzle',
  });
}
