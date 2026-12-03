import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { loadServerConfig } from './config/environment.js';
import { createNodeServerDatabases, type NodeServerDatabases } from './databases.js';

const directories: string[] = [];
const openedDatabases: NodeServerDatabases[] = [];

afterEach(async () => {
  for (const databases of openedDatabases.splice(0)) {
    for (const client of databases.clients) client.close();
  }
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/**
 * Each database owns one kind of data, and the wiring that keeps them apart is
 * easy to undo by accident. Pin where every table actually lands rather than
 * trusting the composition code to stay correct.
 */
describe('createNodeServerDatabases', () => {
  it('puts every table in the database that owns it', async () => {
    const { directory } = await createTestDatabases();

    const tablesByDatabase = {
      meta: await tableNames(`file:${join(directory, 'meta.db')}`),
      metering: await tableNames(`file:${join(directory, 'metering.db')}`),
      jobs: await tableNames(`file:${join(directory, 'jobs.db')}`),
      gateway: await tableNames(`file:${join(directory, 'gateway.db')}`),
    };
    const owners = {
      meta: ['organizations', 'projects', 'users'],
      // Usage aggregates and fact receipts live in the metering database.
      metering: ['usage_fact_daily', 'usage_fact_period', 'usage_fact_receipts'],
      jobs: [
        'conversation_analysis_jobs',
        'gateway_telemetry_jobs',
        'ingest_jobs',
        'telemetry_summary_jobs',
      ],
      gateway: ['gateway_usage_state'],
    } as const;

    for (const [owner, tables] of Object.entries(owners)) {
      const ownerName = owner as keyof typeof owners;
      expect(tablesByDatabase[ownerName]).toEqual(expect.arrayContaining([...tables]));
      for (const [other, otherTables] of Object.entries(tablesByDatabase)) {
        if (other === owner) continue;
        expect(
          otherTables.filter((table) => (tables as readonly string[]).includes(table)),
        ).toEqual([]);
      }
    }
  });

  it('opens one client per database and exposes them all for shutdown', async () => {
    const { databases } = await createTestDatabases();

    expect(databases.clients).toEqual(
      expect.arrayContaining([
        databases.client,
        databases.meteringClient,
        databases.jobsClient,
        databases.gatewayClient,
      ]),
    );
    expect(new Set(databases.clients).size).toBe(4);
  });
});

async function createTestDatabases(): Promise<{
  databases: NodeServerDatabases;
  directory: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-databases-'));
  directories.push(directory);
  const databases = await createNodeServerDatabases(
    loadServerConfig({
      PROVON_META_DB_URL: `libsql:${join(directory, 'meta.db')}`,
      PROVON_METERING_DB_URL: `libsql:${join(directory, 'metering.db')}`,
      PROVON_JOBS_DB_URL: `libsql:${join(directory, 'jobs.db')}`,
      PROVON_GATEWAY_DB_URL: `libsql:${join(directory, 'gateway.db')}`,
      PROVON_TELEMETRY_DB_URL: `duckdb:${join(directory, 'telemetry.duckdb')}`,
    }),
  );
  openedDatabases.push(databases);
  return { databases, directory };
}

async function tableNames(url: string): Promise<string[]> {
  const client = createClient({ url });
  try {
    const result = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    return result.rows.map((row) => String(row.name));
  } finally {
    client.close();
  }
}
