import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('D1 baseline schema migrations in workerd', () => {
  it('applies the production D1 baseline migration', async () => {
    const tables = await env.PROVON_META_DB.prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'
       ORDER BY name`,
    ).all<{ name: string }>();

    expect(tables.results.map((row) => row.name)).toContain('api_keys');
    expect(tables.results.map((row) => row.name)).toContain('user_access_grants');
    expect(tables.results.map((row) => row.name)).toContain('user_authorization_codes');
    expect(tables.results.map((row) => row.name)).not.toContain('provon_usage_records');
    expect(await env.PROVON_META_DB.prepare('PRAGMA foreign_key_check').all()).toMatchObject({
      results: [],
    });

    const meteringTables = await env.PROVON_METERING_DB.prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'
       ORDER BY name`,
    ).all<{ name: string }>();
    expect(meteringTables.results.map((row) => row.name)).toEqual(
      expect.arrayContaining(['usage_fact_receipts', 'usage_fact_daily', 'usage_fact_period']),
    );
  });
});
