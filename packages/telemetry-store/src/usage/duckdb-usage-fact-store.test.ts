import { describe, expect, it } from 'vitest';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { DuckDBUsageFactStore } from './duckdb-usage-fact-store.js';
import type { RawUsageFactRow } from './usage-fact-row.js';

function row(overrides: Partial<RawUsageFactRow> = {}): RawUsageFactRow {
  return {
    id: 'mtus1',
    organization_id: 'org_1',
    project_id: 'p',
    meter: 'telemetry_records',
    metered_object_id: 's1',
    units: 1,
    requested_model: null,
    resolved_model: null,
    input_tokens: null,
    cache_read_input_tokens: null,
    cache_creation_input_tokens: null,
    output_tokens: null,
    reasoning_output_tokens: null,
    occurred_at: 1,
    recorded_at: 2,
    ...overrides,
  };
}

describe('DuckDBUsageFactStore', () => {
  it('appends rows with INSERT OR IGNORE inside one transaction and ignores sources', async () => {
    const queries: CompiledSqlQuery[] = [];
    let transactionCalls = 0;
    const store = new DuckDBUsageFactStore({
      executor: {
        async execute(query) {
          throw new Error(`mutations must run in a transaction: ${query.sql}`);
        },
        async transaction(fn) {
          transactionCalls += 1;
          return fn({
            async execute(query) {
              queries.push(query);
              return { rows: [] };
            },
          });
        },
      },
    });

    await store.appendUsageFacts({
      organizationId: 'org_1',
      rows: [
        row(),
        row({
          id: 'mtus2',
          metered_object_id: 's2',
          meter: 'model_tokens',
          requested_model: 'auto',
          resolved_model: 'deepseek/deepseek-chat',
        }),
      ],
      sources: [{ jobId: 'j', idempotencyKey: 'k', firstRecordIndex: 0, recordCount: 2 }],
    });

    expect(transactionCalls).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('INSERT OR IGNORE INTO "usage_facts"');
    expect(queries[0]?.sql).toContain('"metered_object_id"');
    expect(queries[0]?.sql).toContain('"recorded_at"');
    expect(queries[0]?.sql).not.toContain('"source_id"');
    expect(queries[0]?.sql).not.toContain('"ingested_at"');
    expect(queries[0]?.sql).toContain('"requested_model"');
    expect(queries[0]?.sql).toContain('"resolved_model"');
    expect(queries[0]?.params).toContain('auto');
    expect(queries[0]?.params).toContain('deepseek/deepseek-chat');
  });

  it('no-ops for empty rows and rejects a foreign organization id', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('must not execute');
      },
    };
    const store = new DuckDBUsageFactStore({ executor });
    await store.appendUsageFacts({ organizationId: 'org_1', rows: [] });
    await expect(
      store.appendUsageFacts({
        organizationId: 'org_1',
        rows: [row({ organization_id: 'org_2' })],
      }),
    ).rejects.toThrow('match the append organization');
  });
});
