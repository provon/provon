import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { applyDemoDatabaseMigrations } from './database-migrations.js';

describe('applyDemoDatabaseMigrations', () => {
  it('creates the product and usage tables the demo seed writes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-migrations-'));
    const metaClient = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const meteringClient = createClient({ url: `file:${join(directory, 'metering.db')}` });

    try {
      await expect(
        applyDemoDatabaseMigrations(metaClient, meteringClient),
      ).resolves.toBeUndefined();

      const metaTables = await metaClient.execute(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'mcp_access_policies',
            'mcp_revisions',
            'mcp_server_credentials',
            'mcp_servers',
            'mcp_tools',
            'organizations',
            'projects',
            'users'
          )
        ORDER BY name
      `);
      expect(metaTables.rows.map((row) => row.name)).toEqual([
        'mcp_access_policies',
        'mcp_revisions',
        'mcp_server_credentials',
        'mcp_servers',
        'mcp_tools',
        'organizations',
        'projects',
        'users',
      ]);

      const meteringTables = await meteringClient.execute(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name IN ('usage_fact_receipts', 'usage_fact_daily', 'usage_fact_period')
        ORDER BY name
      `);
      expect(meteringTables.rows.map((row) => row.name)).toEqual([
        'usage_fact_daily',
        'usage_fact_period',
        'usage_fact_receipts',
      ]);

      // The runtime's background queues live in the jobs database, not here.
      // meta.db keeps only its own scheduler records.
      const queueTables = await metaClient.execute(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            'conversation_analysis_jobs',
            'gateway_telemetry_jobs',
            'ingest_jobs',
            'telemetry_summary_jobs'
          )
      `);
      expect(queueTables.rows).toEqual([]);
    } finally {
      metaClient.close();
      meteringClient.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
