import { describe, expect, it } from 'vitest';

import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { DuckDBTraceSummaryMaterializer } from './duckdb-trace-summary-materializer.js';

const TEST_PROJECT_ID = 'protest';

describe('DuckDBTraceSummaryMaterializer', () => {
  it('reuses the persisted UTC event date instead of recalculating it in the local timezone', async () => {
    const queries: CompiledSqlQuery[] = [];
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        throw new Error(`materialization should use the transaction executor: ${query.sql}`);
      },
      async transaction(fn) {
        return fn(txExecutor);
      },
    };
    const materializer = new DuckDBTraceSummaryMaterializer({ executor });

    await materializer.materializeSummariesForTraceIds(TEST_PROJECT_ID, ['trace_1']);

    const insert = queries.find((query) => query.sql.includes('min(event_date)'));
    expect(insert?.sql).toContain('AS event_date');
    expect(insert?.sql).toContain('min(CASE WHEN start_ms > 0 THEN event_date END)');
    expect(insert?.sql).not.toContain('strftime');
    expect(insert?.sql).not.toContain('to_timestamp');
  });
  it('does not publish a false empty summary when event interpretation fails', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T>(query: CompiledSqlQuery) {
        queries.push(query);
        return {
          rows: query.sql.includes('span_events')
            ? ([
                {
                  started_at: 100,
                  first_ingested_at: 100,
                  last_ingested_at: 120,
                  project_id: 'p',
                  trace_id: 't',
                  root_span_name: 'chat',
                  span_count: 1,
                  error_span_count: 0,
                  span_events: [null],
                },
              ] as T[])
            : [],
        };
      },
      async transaction(fn) {
        return fn(executor);
      },
    };
    await expect(
      new DuckDBTraceSummaryMaterializer({ executor }).materializeSummariesForTraceIds('p', ['t']),
    ).rejects.toThrow('events');
    expect(queries.some((query) => query.sql.includes('INSERT'))).toBe(false);
  });

  it('is exact-once on redelivery: every repeat clears the prior rows for the same trace before replace-inserting', async () => {
    const queries: CompiledSqlQuery[] = [];
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        throw new Error(`materialization should use the transaction executor: ${query.sql}`);
      },
      async transaction(fn) {
        return fn(txExecutor);
      },
    };
    const materializer = new DuckDBTraceSummaryMaterializer({ executor });

    // Two deliveries of the same trace id (queue redelivery / repeated drain).
    await materializer.materializeSummariesForTraceIds(TEST_PROJECT_ID, ['trace_1']);
    await materializer.materializeSummariesForTraceIds(TEST_PROJECT_ID, ['trace_1']);

    const scopedDeletes = queries.filter(
      (query) =>
        /DELETE FROM/i.test(query.sql) &&
        query.sql.includes('project_id = ') &&
        /trace_id IN/i.test(query.sql),
    );
    // Each materialization starts by removing the existing summary rows so a
    // repeated redelivery can never accumulate a second row for the same trace.
    // The project id and trace id are bound parameters, so the SQL text itself
    // only needs to carry the scoped DELETE shape. The replacement write uses
    // INSERT OR REPLACE (see materializeSummariesForTraceIdsInTransaction), so
    // the DELETE-then-replace sequence is idempotent for redelivered jobs.
    expect(scopedDeletes).toHaveLength(2);
    const projectionQueries = queries.filter((query) => query.sql.includes('min(event_date)'));
    expect(projectionQueries).toHaveLength(2);
  });
});
