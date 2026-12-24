import { describe, expect, it } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import { compileSqlObject, type CompiledSqlQuery } from '../sql/query-executor.js';
import { duckDbIdentifier } from '../duckdb/sql.js';
import { TRACE_SUMMARY_WRITABLE_COLUMNS } from '../summaries/writable-rows.js';
import {
  traceSummaryEventDateExpression,
  traceSummaryProjection,
  traceSummaryWritableColumnList,
} from './trace-summary-projection.js';

describe('trace summary projection', () => {
  it('keeps DuckDB and Basin SQL semantics identical outside declared capabilities', () => {
    const duckdbQuery = projectionSql('list', sql`duck_event_date()`);
    const basinQuery = projectionSql('array_agg', sql`r2_event_date()`);
    const duckdb = duckdbQuery.sql;
    const basinSql = basinQuery.sql;

    // Both backends return event facts; the application interprets them once.
    expect(duckdb).toContain('array_agg(events_json) AS span_events');
    expect(duckdb).not.toContain('guardrail_hits');
    expect(basinSql).not.toContain('UNNEST');
    expect(normalizeCapabilities(duckdb)).toBe(normalizeCapabilities(basinSql));
    expect(duckdb).toContain(`scope_name IS DISTINCT FROM 'provon.workflow'`);
    expect(duckdb).toContain(
      `(status = 'ERROR' OR error_type IS NOT NULL) AND scope_name IS DISTINCT FROM`,
    );
    expect(duckdbQuery.params).toContain('provon.diagnostics');
    expect(duckdb).toContain('sum(coalesce(input_tokens, 0))');
    expect(duckdb).toContain('__trace_root_rank');
    expect(duckdb).toContain('AS root_span_id');
    expect(duckdb).toContain('AS root_span_name');
    expect(duckdb).toContain('AS root_span_started_at');
    // Non-positive legacy timestamps must not pin the trace start/date to 0/1970.
    expect(duckdb).toContain('CASE WHEN start_ms > 0 THEN start_ms END');
    expect(duckdb).toContain('CASE WHEN start_ms > 0 AND end_ms > 0 THEN end_ms END');
    expect(
      compileSqlObject(sql`SELECT ${traceSummaryEventDateExpression()} AS event_date`).sql,
    ).toContain('min(CASE WHEN start_ms > 0 THEN event_date END)');
    // Root identity, name and start must be read off one elected row, never from
    // independent aggregates a multi-rooted trace can answer separately.
    expect(duckdb).not.toContain('min(span_id) FILTER (WHERE is_root_span)');
    expect(duckdb).not.toContain('min(name) FILTER (WHERE is_root_span)');
    expect(duckdb).not.toContain('min(start_ms) FILTER (WHERE is_root_span)');
    expect(duckdb).toContain(
      `count(*) FILTER (WHERE span_type IS NOT NULL AND span_type != '') > 0`,
    );
    expect(duckdb).not.toContain(`coalesce(span_type, 'trace')`);
    expect(basinSql).toContain(`array_agg(DISTINCT coalesce(environment, 'default'))`);
  });

  it('uses the writable-row field order for direct materialization', () => {
    const columns = compileSqlObject(sql`SELECT ${traceSummaryWritableColumnList()}`).sql;

    expect(columns).toBe(
      `SELECT ${TRACE_SUMMARY_WRITABLE_COLUMNS.map((column) => `"${column}"`).join(', ')}`,
    );
  });
});

function projectionSql(arrayAggregate: 'list' | 'array_agg', eventDate: SQL): CompiledSqlQuery {
  return compileSqlObject(
    traceSummaryProjection({
      sourceTable: duckDbIdentifier('spans'),
      projectId: 'project_1',
      eventDate,
      arrayAggregate,
    }),
  );
}

function normalizeCapabilities(value: string): string {
  return value
    .replaceAll('duck_event_date()', 'event_date_capability()')
    .replaceAll('r2_event_date()', 'event_date_capability()')
    .replaceAll('list(DISTINCT', 'array_capability(DISTINCT')
    .replaceAll('array_agg(DISTINCT', 'array_capability(DISTINCT');
}
