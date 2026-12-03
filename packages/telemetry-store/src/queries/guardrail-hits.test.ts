import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { guardrailHitCount } from './guardrail-hits.js';
import { compileSqlObject } from '../sql/query-executor.js';
import { duckDbTelemetrySqlDialect, basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

describe('guardrail hit SQL', () => {
  it('binds namespaced keys using backend-specific JSON extraction', () => {
    const duckdb = compileSqlObject(
      guardrailHitCount(sql`guardrail_hits`, 'provon.guard.pii', duckDbTelemetrySqlDialect),
    );
    const r2 = compileSqlObject(
      guardrailHitCount(sql`guardrail_hits`, 'provon.guard.pii', basinSqlTelemetrySqlDialect),
    );
    expect(duckdb.sql).toContain('json_extract_string');
    expect(duckdb.params).toEqual(['$."provon.guard.pii"']);
    expect(r2.sql).toContain('json_get_int');
    expect(r2.params).toEqual(['provon.guard.pii']);
  });
});
