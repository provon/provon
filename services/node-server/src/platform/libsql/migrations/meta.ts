import type { Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { resolvePackageMigrationsFolder } from './resolution.js';

export async function applyMetaDbMigrations(client: Client): Promise<void> {
  const migrationsFolder = await resolveMetaDbMigrationsFolder();
  await migrate(createMetaDb(client), { migrationsFolder });
}

export async function resolveMetaDbMigrationsFolder(): Promise<string> {
  return resolvePackageMigrationsFolder({
    packageEntry: '@provon/meta-store/db/meta-db',
    relativeToPackageEntry: '../../drizzle',
    sourceCandidates: [new URL('../../../../../packages/meta-store/drizzle', import.meta.url)],
    label: '@provon/meta-store Drizzle',
  });
}
