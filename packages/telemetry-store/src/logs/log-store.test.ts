import { describe, expect, it } from 'vitest';
import { OTelLogRecordSchema } from '@provon/telemetry-schema';

import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { DuckDBLogStore } from './log-store.js';

const TEST_PROJECT_ID = 'protest';

describe('DuckDBLogStore', () => {
  it('appends projected logs inside one transaction', async () => {
    const queries: CompiledSqlQuery[] = [];
    let transactionCalls = 0;
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        throw new Error(`appendLogs should use the transaction executor: ${query.sql}`);
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(txExecutor);
      },
    };
    const store = new DuckDBLogStore({ executor });

    await store.appendLogs(TEST_PROJECT_ID, [
      OTelLogRecordSchema.parse({
        time_ms: 1,
        body: 'hello',
        severity_text: 'INFO',
      }),
    ]);

    expect(transactionCalls).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('INSERT OR REPLACE INTO "logs"');
  });

  it('rejects log mutations without transaction support', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('mutation must not execute outside a transaction');
      },
    };
    const store = new DuckDBLogStore({ executor });
    const log = OTelLogRecordSchema.parse({ time_ms: 1, body: 'hello' });

    await expect(store.appendLogs(TEST_PROJECT_ID, [log])).rejects.toThrow(
      'appendLogs requires a telemetry executor with transaction support',
    );
    await expect(store.clearLogs(TEST_PROJECT_ID)).rejects.toThrow(
      'clearLogs requires a telemetry executor with transaction support',
    );
  });

  it('scopes log row ids by append source when provenance is provided', async () => {
    const queries: CompiledSqlQuery[] = [];
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
      async transaction(fn) {
        return fn(txExecutor);
      },
    };
    const store = new DuckDBLogStore({ executor });
    const log = OTelLogRecordSchema.parse({
      time_ms: 1,
      body: 'same event',
      severity_text: 'INFO',
    });

    await store.appendLogs(TEST_PROJECT_ID, [log], {
      sources: [
        { jobId: 'job_1', idempotencyKey: 'payload_1', firstRecordIndex: 0, recordCount: 1 },
      ],
    });
    await store.appendLogs(TEST_PROJECT_ID, [log], {
      sources: [
        { jobId: 'job_2', idempotencyKey: 'payload_2', firstRecordIndex: 0, recordCount: 1 },
      ],
    });

    expect(queries[0]?.params[1]).not.toEqual(queries[1]?.params[1]);
  });

  it('reads append-only logs through deduped logical tables', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBLogStore({ executor, tableShape: 'append-only' });

    await store.listLogs(TEST_PROJECT_ID, { startMs: 86_400_000, endMs: 172_800_000 });
    await store.countLogs(TEST_PROJECT_ID);

    const sql = queries.map((query) => query.sql).join('\n');
    expect(sql).toContain('"deduped_logs" AS');
    expect(sql).toContain('event_date >=');
    expect(sql).toContain('event_date <=');
    expect(sql).toContain('row_number() OVER');
  });
});
