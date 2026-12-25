import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { compileFilterStateToDuckDb, type FilterColumnSqlMap } from './filter-compiler.js';
import { compileSqlObject } from '../sql/query-executor.js';
import { duckDbTelemetrySqlDialect, basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

describe('filter compiler', () => {
  const columns: FilterColumnSqlMap = {
    duration: 'duration_ms',
    labels: { contains: (value) => sql`contains(coalesce(labels, ''), ${value})` },
  };
  for (const dialect of [duckDbTelemetrySqlDialect, basinSqlTelemetrySqlDialect]) {
    for (const operator of ['any of', 'all of', 'none of'] as const) {
      it(`compiles ${operator} derived collection membership with grouping in ${dialect.name}`, () => {
        const predicate = compileFilterStateToDuckDb(
          [
            { type: 'arrayOptions', column: 'labels', operator, value: ['a', "b' OR TRUE"] },
            { type: 'number', column: 'duration', operator: '>', value: 10 },
          ],
          columns,
          dialect,
        )!;
        const query = compileSqlObject(predicate);
        expect(query.params).toEqual(['a', "b' OR TRUE", 10]);
        expect(query.sql).not.toContain("b' OR TRUE");
        expect(query.sql).toContain(operator === 'all of' ? ' AND ' : ' OR ');
        expect(query.sql).toContain('duration_ms');
        if (operator === 'none of') expect(query.sql).toMatch(/NOT \(contains.* OR .*\)/);
      });
    }
  }
  it('does not silently drop an unsupported condition type for a derived collection', () => {
    const query = compileSqlObject(
      compileFilterStateToDuckDb(
        [{ type: 'number', column: 'labels', operator: '>', value: 10 }],
        columns,
      )!,
    );
    expect(query.sql).toContain('FALSE');
  });
  it('ignores unfilled numeric and date conditions', () => {
    expect(
      compileFilterStateToDuckDb(
        [{ type: 'number', column: 'duration', operator: '>', value: null }],
        columns,
      ),
    ).toBeNull();
    const compiled = compileFilterStateToDuckDb(
      [
        { type: 'number', column: 'duration', operator: '>', value: null },
        { type: 'datetime', column: 'duration', operator: '<', value: null },
        { type: 'number', column: 'duration', operator: '<=', value: 50 },
      ],
      columns,
    );
    const query = compileSqlObject(compiled!);
    expect(query.sql).toContain('"duration_ms" <= $1');
    expect(query.params).toEqual([50]);
  });
});
