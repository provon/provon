import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createClient } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { describe, expect, it } from 'vitest';
import { createMeteringDb } from '../db/metering-db.js';

interface DrizzleJournal {
  readonly entries: readonly { when: number }[];
}

describe('metering-store migrations', () => {
  it('applies the complete migration chain idempotently', async () => {
    const client = createClient({ url: 'file::memory:' });
    const migrationsFolder = resolve(import.meta.dirname, '../../drizzle');
    const db = createMeteringDb(client);
    const journal = JSON.parse(
      await readFile(resolve(migrationsFolder, 'meta/_journal.json'), 'utf8'),
    ) as DrizzleJournal;

    await expect(migrate(db, { migrationsFolder })).resolves.toBeUndefined();
    await expect(migrate(db, { migrationsFolder })).resolves.toBeUndefined();

    const migrations = await client.execute('SELECT count(*) AS count FROM "__drizzle_migrations"');
    expect(Number(migrations.rows[0]?.['count'])).toBe(journal.entries.length);

    const tables = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'usage_fact_%' ORDER BY name",
    );
    expect(tables.rows.map((row) => row['name'])).toEqual([
      'usage_fact_daily',
      'usage_fact_period',
      'usage_fact_receipts',
    ]);
    for (const table of ['usage_fact_daily', 'usage_fact_period']) {
      const columns = await client.execute(`PRAGMA table_info("${table}")`);
      const names = columns.rows.map((row) => row['name']);
      expect(names).toContain('meter');
      expect(names).toContain('reasoning_output_tokens');
      expect(names).not.toContain('category');
      expect(names).not.toContain('reasoning_tokens');
      const definition = await client.execute({
        sql: 'SELECT sql FROM sqlite_master WHERE name = ?',
        args: [table],
      });
      expect(definition.rows[0]?.['sql']).toContain(`${table}_meter_check`);
      expect(definition.rows[0]?.['sql']).toContain(
        "'gateway_requests', 'telemetry_records', 'diagnosis_runs'",
      );
    }
    client.close();
  });
});
