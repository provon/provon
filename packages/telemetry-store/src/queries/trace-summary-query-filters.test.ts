import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { traceSummaryFilters } from './trace-summary-query-filters.js';
import { compileSqlObject } from '../sql/query-executor.js';
import { basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

describe('trace summary issue filters', () => {
  it('pushes errors into SQL before pagination', () => {
    const compiled = compileSqlObject(
      sql.join(traceSummaryFilters({ issue: 'errors' }), sql` AND `),
    );
    expect(compiled.sql).toContain("lower(status) = 'error' OR error_span_count > 0");
  });
  it('uses actual guardrail evidence in both storage dialects', () => {
    const duckdb = compileSqlObject(
      sql.join(traceSummaryFilters({ issue: 'guardrails' }), sql` AND `),
    );
    const r2 = compileSqlObject(
      sql.join(
        traceSummaryFilters({ issue: 'guardrails' }, basinSqlTelemetrySqlDialect),
        sql` AND `,
      ),
    );
    expect(duckdb.sql).toContain('json_keys(guardrail_hits)');
    expect(r2.sql).toContain('json_length(guardrail_hits)');
    for (const query of [duckdb, r2]) expect(query.sql).not.toContain('blocked');
  });
  it('combines rule, range and column filters before paging with bound plugin keys', () => {
    const compiled = compileSqlObject(
      sql.join(
        traceSummaryFilters({
          range: { startMs: 100, endMs: 200 },
          filters: [
            {
              type: 'arrayOptions',
              column: 'guardrail_rules',
              operator: 'any of',
              value: ['provon.guard.pii'],
            },
            { type: 'number', column: 'duration_ms', operator: '>', value: 20 },
          ],
        }),
        sql` AND `,
      ),
    );
    expect(compiled.sql).toContain('json_extract_string');
    expect(compiled.sql).toContain('duration_ms');
    expect(compiled.params).toContain('$."provon.guard.pii"');
    const invalid = compileSqlObject(
      sql.join(
        traceSummaryFilters({
          filters: [
            {
              type: 'arrayOptions',
              column: 'guardrail_rules',
              operator: 'any of',
              value: ["x' OR TRUE"],
            },
          ],
        }),
        sql` AND `,
      ),
    );
    expect(invalid.sql).toContain('FALSE');
    expect(invalid.sql).not.toContain("x' OR TRUE");
  });
});
