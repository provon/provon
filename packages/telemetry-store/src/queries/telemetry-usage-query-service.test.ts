import { describe, expect, it } from 'vitest';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { createDuckDBTelemetryUsageQueryService } from './telemetry-usage-query-service.js';

describe('DuckDBTelemetryUsageQueryService', () => {
  it('pushes append-only usage filters into row_number dedupe inputs', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [{ count: 1 }] };
      },
    };
    const service = createDuckDBTelemetryUsageQueryService({
      executor,
      tableShape: 'append-only',
      spansTable: 'provon.spans',
      logsTable: 'provon.logs',
      metricsTable: 'provon.metrics',
    });

    const usage = await service.getTelemetryUsage({
      organizationId: 'org_1',
      projectIds: ['project_1', 'project_2'],
      start: new Date(1_000),
      end: new Date(2_000),
    });

    expect(usage).toMatchObject({ spans: 1, logs: 1, metrics: 1, dataEvents: 3 });
    expect(queries).toHaveLength(3);
    expectAppendOnlyDedupeInput(queries[0].sql, '"provon"."spans"', 'start_ms', 'deduped_spans');
    expectAppendOnlyDedupeInput(queries[1].sql, '"provon"."logs"', 'time_ms', 'deduped_logs');
    expectAppendOnlyDedupeInput(queries[2].sql, '"provon"."metrics"', 'time_ms', 'deduped_metrics');
  });

  it('keeps unique-key telemetry usage queries direct', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [{ count: 1 }] };
      },
    };
    const service = createDuckDBTelemetryUsageQueryService({ executor });

    await service.getTelemetryUsage({
      organizationId: 'org_1',
      projectIds: ['project_1'],
      start: new Date(1_000),
      end: new Date(2_000),
    });

    const sql = queries.map((query) => query.sql).join('\n');
    expect(sql).toContain('FROM "spans"');
    expect(sql).toContain('FROM "logs"');
    expect(sql).toContain('FROM "metrics"');
    expect(sql).not.toContain('row_number() OVER');
    expect(sql).toContain('scope_name IS DISTINCT FROM');
    expect(queries[0]?.params).toContain('provon.diagnostics');
  });
});

function expectAppendOnlyDedupeInput(
  rawSql: string,
  table: string,
  timeColumn: string,
  alias: string,
): void {
  const sql = rawSql.replace(/\s+/g, ' ').trim();
  const innerWhere = new RegExp(
    `FROM ${escapeRegExp(table)} WHERE project_id IN \\([^)]*\\) ` +
      `AND ${timeColumn} >= \\$\\d+ AND ${timeColumn} < \\$\\d+`,
  );

  expect(sql).toContain(`"${alias}" AS`);
  expect(sql).toContain('row_number() OVER');
  expect(sql).toContain('PARTITION BY project_id, id');
  expect(sql).toMatch(innerWhere);
  expect(sql).toContain('WHERE __provon_row_rank = 1');
  expect(sql).toContain(`FROM "${alias}"`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
