import { describe, expect, it } from 'vitest';
import { OTelMetricPointSchema } from '@provon/telemetry-schema';

import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { DuckDBMetricStore } from './metric-store.js';

const TEST_PROJECT_ID = 'protest';

describe('DuckDBMetricStore', () => {
  it('appends projected metrics inside one transaction', async () => {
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
        throw new Error(`appendMetrics should use the transaction executor: ${query.sql}`);
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(txExecutor);
      },
    };
    const store = new DuckDBMetricStore({ executor });

    await store.appendMetrics(TEST_PROJECT_ID, [
      OTelMetricPointSchema.parse({
        metric_name: 'gen_ai.client.token.usage',
        type: 'sum',
        time_ms: 1,
        value: 42,
        aggregation_temporality: 'CUMULATIVE',
        is_monotonic: true,
      }),
    ]);

    expect(transactionCalls).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('INSERT OR REPLACE INTO "metrics"');
  });

  it('rejects metric mutations without transaction support', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('mutation must not execute outside a transaction');
      },
    };
    const store = new DuckDBMetricStore({ executor });
    const metric = OTelMetricPointSchema.parse({
      metric_name: 'requests',
      type: 'sum',
      time_ms: 1,
      value: 1,
      aggregation_temporality: 'CUMULATIVE',
      is_monotonic: true,
    });

    await expect(store.appendMetrics(TEST_PROJECT_ID, [metric])).rejects.toThrow(
      'appendMetrics requires a telemetry executor with transaction support',
    );
    await expect(store.clearMetrics(TEST_PROJECT_ID)).rejects.toThrow(
      'clearMetrics requires a telemetry executor with transaction support',
    );
  });

  it('scopes metric row ids by append source when provenance is provided', async () => {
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
    const store = new DuckDBMetricStore({ executor });
    const metric = OTelMetricPointSchema.parse({
      metric_name: 'gen_ai.client.token.usage',
      type: 'sum',
      time_ms: 1,
      value: 42,
      aggregation_temporality: 'CUMULATIVE',
      is_monotonic: true,
    });

    await store.appendMetrics(TEST_PROJECT_ID, [metric], {
      sources: [
        { jobId: 'job_1', idempotencyKey: 'payload_1', firstRecordIndex: 0, recordCount: 1 },
      ],
    });
    await store.appendMetrics(TEST_PROJECT_ID, [metric], {
      sources: [
        { jobId: 'job_2', idempotencyKey: 'payload_2', firstRecordIndex: 0, recordCount: 1 },
      ],
    });

    expect(queries[0]?.params[1]).not.toEqual(queries[1]?.params[1]);
  });

  it('reads append-only metrics through deduped logical tables', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBMetricStore({ executor, tableShape: 'append-only' });

    await store.listMetrics(TEST_PROJECT_ID, { startMs: 86_400_000, endMs: 172_800_000 });
    await store.countMetrics(TEST_PROJECT_ID);

    const sql = queries.map((query) => query.sql).join('\n');
    expect(sql).toContain('"deduped_metrics" AS');
    expect(sql).toContain('event_date >=');
    expect(sql).toContain('event_date <=');
    expect(sql).toContain('row_number() OVER');
  });

  it('returns the persisted metric projection without inventing OTLP point fields', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        return {
          rows: [
            {
              id: 'metric_1',
              metric_name: 'queue.depth',
              description: 'Current queue depth',
              unit: '1',
              type: 'gauge',
              start_time_ms: null,
              time_ms: 1_000,
              scope_name: 'worker',
              value: 42,
              count: null,
              sum: null,
              min: null,
              max: null,
            },
          ],
        };
      },
    };
    const store = new DuckDBMetricStore({ executor });

    await expect(store.listMetrics(TEST_PROJECT_ID)).resolves.toEqual({
      metrics: [
        {
          metric_name: 'queue.depth',
          description: 'Current queue depth',
          unit: '1',
          type: 'gauge',
          start_time_ms: null,
          time_ms: 1_000,
          scope_name: 'worker',
          value: 42,
          count: null,
          sum: null,
          min: null,
          max: null,
        },
      ],
      pagination: { limit: 100, nextCursor: null },
    });
  });
});
