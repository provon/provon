import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDuckDBExecutor, isReadOnlyStatement } from './query-executor.js';

const directories: string[] = [];
const executors: { close(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/**
 * Routing decides which connection a statement runs on. A read sent to the
 * write connection only waits; a write sent to the read pool escapes DuckDB's
 * single-writer serialization, so the classifier must never call a write
 * read-only.
 */
describe('isReadOnlyStatement', () => {
  it('accepts plain reads', () => {
    expect(isReadOnlyStatement('SELECT 1')).toBe(true);
    expect(isReadOnlyStatement('  select * from spans where project_id = $1')).toBe(true);
    expect(isReadOnlyStatement('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true);
  });

  it('rejects writes hidden behind a leading WITH', () => {
    // Both shapes are emitted by the trace-summary materializer.
    expect(
      isReadOnlyStatement(`WITH ids(trace_id) AS (SELECT 'a')
        DELETE FROM trace_summaries WHERE trace_id IN (SELECT trace_id FROM ids)`),
    ).toBe(false);
    expect(
      isReadOnlyStatement(`WITH ids(trace_id) AS (SELECT 'a')
        INSERT OR REPLACE INTO trace_summaries SELECT * FROM spans`),
    ).toBe(false);
  });

  it('rejects statements that do not start as a read', () => {
    for (const sql of [
      'INSERT INTO spans VALUES (1)',
      'UPDATE spans SET name = $1',
      'DELETE FROM spans',
      'CREATE TABLE spans (id TEXT)',
      'BEGIN TRANSACTION',
      'CHECKPOINT',
    ]) {
      expect(isReadOnlyStatement(sql)).toBe(false);
    }
  });

  it('is not fooled by keywords inside string literals or identifiers', () => {
    expect(isReadOnlyStatement(`SELECT 'insert' AS verb FROM spans`)).toBe(true);
    expect(isReadOnlyStatement(`SELECT "delete" FROM spans`)).toBe(true);
    expect(isReadOnlyStatement(`SELECT name FROM spans -- delete me`)).toBe(true);
    expect(isReadOnlyStatement(`SELECT name /* update later */ FROM spans`)).toBe(true);
  });

  it('is not fooled by column names that merely contain a keyword', () => {
    expect(isReadOnlyStatement('SELECT inserted_at, updated_at FROM spans')).toBe(true);
  });
});

describe('createDuckDBExecutor', () => {
  it('keeps reads responsive while a long write runs', async () => {
    const executor = await testExecutor();
    await executor.execute({ sql: 'CREATE TABLE spans (id BIGINT, payload VARCHAR)', params: [] });
    await executor.execute({
      sql: `INSERT INTO spans SELECT i, repeat('x', 200) FROM range(200000) t(i)`,
      params: [],
    });

    const write = executor.execute({
      sql: `INSERT INTO spans SELECT 1000000 + i, repeat('y', 200) FROM range(200000) t(i)`,
      params: [],
    });
    const readStart = performance.now();
    const read = await executor.execute<{ n: number | bigint }>({
      sql: 'SELECT count(*) AS n FROM spans WHERE id = 42',
      params: [],
    });
    const readMs = performance.now() - readStart;
    await write;

    expect(Number(read.rows[0]?.n)).toBe(1);
    // Measured: ~1ms on its own connection, ~45ms queued behind the append on
    // this dataset. The bound has to sit between those to mean anything — a
    // looser one passes even when every statement is serialized again.
    expect(readMs).toBeLessThan(15);
  });

  it('runs reads concurrently rather than one at a time', async () => {
    const executor = await testExecutor({ readConnections: 4 });

    // Four heavy reads in parallel are not faster in wall-clock terms: DuckDB
    // already parallelises a single query across the machine's cores, so on a
    // small CI runner they merely contend and total time stays flat. The
    // guarantee worth pinning down is head-of-line freedom — a short read
    // started while a long one is running completes first instead of queueing
    // behind it, which cannot happen if reads are serialized on one connection.
    const heavyDoneAt = executor
      .execute({
        sql: 'SELECT i % 1000 AS bucket, count(*) AS c FROM range(5000000) t(i) GROUP BY bucket',
        params: [],
      })
      .then(() => performance.now());
    const light = await executor.execute<{ n: number }>({ sql: 'SELECT 42 AS n', params: [] });
    const lightDoneAt = performance.now();

    expect(Number(light.rows[0]?.n)).toBe(42);
    expect(lightDoneAt).toBeLessThan(await heavyDoneAt);
  });

  it('routes a CTE-prefixed write to the write connection', async () => {
    const executor = await testExecutor();
    await executor.execute({ sql: 'CREATE TABLE summaries (trace_id VARCHAR)', params: [] });
    await executor.execute({
      sql: `WITH ids(trace_id) AS (SELECT 'trace_1' UNION ALL SELECT 'trace_2')
            INSERT INTO summaries SELECT trace_id FROM ids`,
      params: [],
    });
    await executor.execute({
      sql: `WITH ids(trace_id) AS (SELECT 'trace_1')
            DELETE FROM summaries WHERE trace_id IN (SELECT trace_id FROM ids)`,
      params: [],
    });

    const rows = await executor.execute<{ trace_id: string }>({
      sql: 'SELECT trace_id FROM summaries',
      params: [],
    });
    expect(rows.rows.map((row) => row.trace_id)).toEqual(['trace_2']);
  });

  it('sees committed writes from the read pool', async () => {
    const executor = await testExecutor();
    await executor.execute({ sql: 'CREATE TABLE spans (id BIGINT)', params: [] });
    await executor.transaction(async (tx) => {
      await tx.execute({ sql: 'INSERT INTO spans VALUES (1), (2)', params: [] });
    });

    const rows = await executor.execute<{ n: number | bigint }>({
      sql: 'SELECT count(*) AS n FROM spans',
      params: [],
    });
    expect(Number(rows.rows[0]?.n)).toBe(2);
  });

  it('does not expose a rolled-back transaction to readers', async () => {
    const executor = await testExecutor();
    await executor.execute({ sql: 'CREATE TABLE spans (id BIGINT)', params: [] });
    await expect(
      executor.transaction(async (tx) => {
        await tx.execute({ sql: 'INSERT INTO spans VALUES (1)', params: [] });
        throw new Error('rollback please');
      }),
    ).rejects.toThrow('rollback please');

    const rows = await executor.execute<{ n: number | bigint }>({
      sql: 'SELECT count(*) AS n FROM spans',
      params: [],
    });
    expect(Number(rows.rows[0]?.n)).toBe(0);
  });

  it('rejects an already-aborted query before touching the database', async () => {
    const executor = await testExecutor();
    const controller = new AbortController();
    controller.abort(new Error('caller went away'));

    await expect(
      executor.execute({ sql: 'SELECT 1', params: [] }, { signal: controller.signal }),
    ).rejects.toThrow('caller went away');
  });

  it('releases a read connection back to the pool after a failure', async () => {
    const executor = await testExecutor({ readConnections: 1 });
    await expect(
      executor.execute({ sql: 'SELECT * FROM missing_table', params: [] }),
    ).rejects.toThrow();

    // With a pool of one, a leaked connection would hang this call forever.
    const rows = await executor.execute<{ n: number }>({ sql: 'SELECT 1 AS n', params: [] });
    expect(Number(rows.rows[0]?.n)).toBe(1);
  });
});

async function testExecutor(opts: { readConnections?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'provon-duckdb-'));
  directories.push(directory);
  const executor = createDuckDBExecutor({
    localPath: join(directory, 'telemetry.duckdb'),
    ...(opts.readConnections === undefined ? {} : { readConnections: opts.readConnections }),
  });
  executors.push(executor);
  return executor;
}
