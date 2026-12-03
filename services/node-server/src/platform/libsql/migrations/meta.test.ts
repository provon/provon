import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createClient } from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations, resolveMetaDbMigrationsFolder } from './meta.js';

interface DrizzleJournal {
  readonly entries: readonly DrizzleJournalEntry[];
}

interface DrizzleJournalEntry {
  readonly when: number;
  readonly tag: string;
}

describe('applyMetaDbMigrations', () => {
  it('applies the current meta-store migration baseline idempotently', async () => {
    const client = createClient({ url: 'file::memory:' }) as unknown as SqlExecutor;
    const migrationsFolder = await resolveMetaDbMigrationsFolder();
    const migrationJournal = await readMigrationJournal(migrationsFolder);
    const latestMigration = latestJournalMigration(migrationJournal);

    await expect(applyMetaDbMigrations(client)).resolves.toBeUndefined();
    await expect(applyMetaDbMigrations(client)).resolves.toBeUndefined();

    const result = await client.execute(
      'SELECT count(*) AS count, max(created_at) AS latest FROM "__drizzle_migrations"',
    );
    expect(result.rows[0]).toMatchObject({
      count: migrationJournal.entries.length,
      latest: latestMigration.when,
    });

    const tables = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('gateway_usage_policies', 'ingest_jobs', 'gateway_usage_windows') ORDER BY name",
    );
    expect(tables.rows.map((row) => row.name)).toEqual(['gateway_usage_policies']);
  });
});

async function readMigrationJournal(migrationsFolder: string): Promise<DrizzleJournal> {
  return JSON.parse(
    await readFile(resolve(migrationsFolder, 'meta/_journal.json'), 'utf8'),
  ) as DrizzleJournal;
}

function latestJournalMigration(journal: DrizzleJournal): DrizzleJournalEntry {
  const latestMigration = journal.entries.reduce<DrizzleJournalEntry | null>(
    (latest, entry) => (!latest || entry.when > latest.when ? entry : latest),
    null,
  );
  if (!latestMigration) throw new Error('Expected at least one meta-store migration');
  return latestMigration;
}
