import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createClient } from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { describe, expect, it } from 'vitest';
import { applyMeteringDbMigrations, resolveMeteringDbMigrationsFolder } from './metering.js';

interface DrizzleJournal {
  readonly entries: readonly { when: number }[];
}

describe('applyMeteringDbMigrations', () => {
  it('locates and applies the metering-store migration chain idempotently', async () => {
    const client = createClient({ url: 'file::memory:' }) as unknown as SqlExecutor;
    const migrationsFolder = await resolveMeteringDbMigrationsFolder();
    const journal = JSON.parse(
      await readFile(resolve(migrationsFolder, 'meta/_journal.json'), 'utf8'),
    ) as DrizzleJournal;

    await expect(applyMeteringDbMigrations(client)).resolves.toBeUndefined();
    await expect(applyMeteringDbMigrations(client)).resolves.toBeUndefined();

    const migrations = await client.execute('SELECT count(*) AS count FROM "__drizzle_migrations"');
    expect(Number(migrations.rows[0]?.['count'])).toBe(journal.entries.length);
    const usageFacts = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'usage_fact_%' ORDER BY name",
    );
    expect(usageFacts.rows.map((row) => row['name'])).toEqual([
      'usage_fact_daily',
      'usage_fact_period',
      'usage_fact_receipts',
    ]);
  });
});
