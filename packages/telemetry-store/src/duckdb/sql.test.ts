import { describe, expect, it } from 'vitest';
import {
  duckDbInsertOrReplaceQuery,
  executeDuckDbInsertOrReplaceInChunks,
  stringArray,
} from './sql.js';
import type { CompiledSqlQuery } from '../sql/query-executor.js';

describe('DuckDB SQL helpers', () => {
  it('compiles bulk inserts with the executor-wide Postgres placeholder contract', () => {
    const query = duckDbInsertOrReplaceQuery(
      'tenant_1.spans',
      ['project_id', 'span_id', 'start_ms'],
      [
        { project_id: 'proj_1', span_id: 'span_1', start_ms: 10 },
        { project_id: 'proj_1', span_id: 'span_2', start_ms: 20 },
      ],
    );

    expect(query).toEqual({
      sql: 'INSERT OR REPLACE INTO "tenant_1"."spans" ("project_id", "span_id", "start_ms") VALUES ($1, $2, $3), ($4, $5, $6)',
      params: ['proj_1', 'span_1', 10, 'proj_1', 'span_2', 20],
    });
    expect(query.sql).not.toContain('?');
  });

  it('keeps chunked insert queries independently executable', async () => {
    const queries: CompiledSqlQuery[] = [];

    await executeDuckDbInsertOrReplaceInChunks(
      async (query) => {
        queries.push(query);
      },
      'logs',
      ['id', 'body'],
      [
        { id: 'log_1', body: 'one' },
        { id: 'log_2', body: 'two' },
      ],
      1,
    );

    expect(queries).toHaveLength(2);
    expect(queries.map((query) => query.sql)).toEqual([
      'INSERT OR REPLACE INTO "logs" ("id", "body") VALUES ($1, $2)',
      'INSERT OR REPLACE INTO "logs" ("id", "body") VALUES ($1, $2)',
    ]);
    expect(queries.map((query) => query.params)).toEqual([
      ['log_1', 'one'],
      ['log_2', 'two'],
    ]);
  });

  it('normalizes list values returned as arrays or JSON strings', () => {
    expect(stringArray(['production', '', null, 'staging'])).toEqual(['production', 'staging']);
    expect(stringArray('["gpt-4o-mini","","claude"]')).toEqual(['gpt-4o-mini', 'claude']);
    expect(stringArray('not-json')).toEqual([]);
  });
});
