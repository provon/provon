import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { coordinateSqliteClient, isSqliteBusyError } from './client.js';

describe('coordinateSqliteClient', () => {
  let directory: string | undefined;
  let client: Client | undefined;

  afterEach(async () => {
    client?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('serializes regular statements behind interactive transactions', async () => {
    client = await createTestClient();
    await client.execute('CREATE TABLE records (id INTEGER PRIMARY KEY)');

    const transaction = await client.transaction('write');
    await transaction.execute('INSERT INTO records (id) VALUES (1)');

    let outsideStatementFinished = false;
    const outsideStatement = client.execute('INSERT INTO records (id) VALUES (2)').then(() => {
      outsideStatementFinished = true;
    });
    await Promise.resolve();

    expect(outsideStatementFinished).toBe(false);

    await transaction.commit();
    await outsideStatement;

    const result = await client.execute('SELECT COUNT(*) AS count FROM records');
    expect(result.rows[0]?.count).toBe(2);
  });

  it('reapplies connection-scoped pragmas after libSQL rotates the connection', async () => {
    client = await createTestClient();

    await expectPragmas(client, 50);

    const transaction = await client.transaction('write');
    await transaction.commit();

    await expectPragmas(client, 50);
  });

  it('recognizes wrapped SQLite busy errors', () => {
    expect(
      isSqliteBusyError({
        cause: {
          code: 'SQLITE_BUSY_SNAPSHOT',
          rawCode: 517,
        },
      }),
    ).toBe(true);
    expect(isSqliteBusyError(new Error('database is locked'))).toBe(false);
  });

  async function createTestClient(): Promise<Client> {
    directory = await mkdtemp(join(tmpdir(), 'provon-coordinated-sqlite-'));
    return coordinateSqliteClient(createClient({ url: `file:${join(directory, 'meta.db')}` }), {
      busyTimeoutMs: 50,
      busyRetryAttempts: 2,
      busyRetryBaseDelayMs: 0,
      busyRetryMaxDelayMs: 0,
    });
  }
});

async function expectPragmas(client: Client, busyTimeoutMs: number): Promise<void> {
  const foreignKeys = await client.execute('PRAGMA foreign_keys');
  const busyTimeout = await client.execute('PRAGMA busy_timeout');
  const journalMode = await client.execute('PRAGMA journal_mode');

  expect(foreignKeys.rows[0]?.foreign_keys).toBe(1);
  expect(busyTimeout.rows[0]?.timeout).toBe(busyTimeoutMs);
  expect(journalMode.rows[0]?.journal_mode).toBe('wal');
}
