import { describe, expect, it } from 'vitest';
import { createDuckDBTelemetrySummaryQueryService } from './telemetry-summary-query-service.js';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

function recordingExecutor(queries: CompiledSqlQuery[]): TelemetryQueryExecutor {
  return {
    async execute<T>(query: CompiledSqlQuery) {
      queries.push(query);
      return { rows: [] as T[] };
    },
  };
}

describe('telemetry summary guardrail queries', () => {
  it('aggregates R2 summaries only after deduplication with supported JSON functions', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
      sqlDialect: basinSqlTelemetrySqlDialect,
      summaryTableShape: 'append-only',
    });
    await service.getGuardrailStats('p', {
      range: { startMs: 0, endMs: 1000 },
      pluginIds: ['provon.guard.pii', 'provon.guard.old-rule'],
    });
    const query = queries[0]!;
    expect(query.sql).toContain('PARTITION BY project_id, trace_id');
    expect(query.sql).toContain('json_get_int');
    expect(query.sql).toContain('UNION ALL');
    expect(query.sql).not.toContain('raw_span_json');
    expect(query.sql).not.toContain('UNNEST');
    expect(query.params).toContain('provon.guard.old-rule');
  });
  it('pushes predicates into append-only span queries before the page limit', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
      sqlDialect: basinSqlTelemetrySqlDialect,
      querySource: 'append-only-spans',
    });
    await service.listTraces('p', {
      filters: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii'],
        },
      ],
      range: { startMs: 0, endMs: 1000 },
      limit: 20,
    });
    await service.getTraceStats('p', {
      filters: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii'],
        },
      ],
      range: { startMs: 0, endMs: 1000 },
      bucketMs: 100,
    });
    for (const query of queries) {
      expect(query.sql).toContain('array_agg(events_json) AS span_events');
      expect(query.sql).not.toContain('guardrail_hits');
      expect(query.sql).toContain('FROM "deduped_spans"');
      expect(query.sql).not.toContain('UNNEST');
      expect(query.sql).not.toContain('raw_span_json');
    }
    expect(queries[0]!.sql).toContain('LIMIT 10001');
  });
  it('pushes a positive conversation filter down to a trace prefilter on append-only spans', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
      querySource: 'append-only-spans',
    });

    await service.listTraces('p', {
      filters: [
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['conv-1'],
        },
      ],
      limit: 1,
    });

    const sql = queries[0]!.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('SELECT DISTINCT trace_id FROM "spans"');
    expect(sql).toContain('conversation_id IN (');
    expect(sql.match(/trace_id IN \( SELECT DISTINCT trace_id/g)).toHaveLength(2);
    expect(queries[0]!.params).toEqual(expect.arrayContaining(['conv-1']));
  });
  it('does not push a negative conversation filter down to the span scan', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
      querySource: 'append-only-spans',
    });

    await service.listTraces('p', {
      filters: [
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'none of',
          value: ['conv-1'],
        },
      ],
      limit: 1,
    });

    expect(queries[0]!.sql).not.toContain('SELECT DISTINCT trace_id');
  });
  it('interprets event facts before filtering, cursor slicing and statistics', async () => {
    const event = (id: string) => ({
      name: 'provon.guard.match',
      time_ms: 100,
      attributes: { 'provon.guard.plugin.id': id },
    });
    const rows = [
      { trace_id: 'c', started_at: 100, span_count: 1, span_events: ['[]'] },
      {
        trace_id: 'b',
        started_at: 100,
        span_count: 2,
        span_events: [
          JSON.stringify([event('provon.guard.pii')]),
          JSON.stringify([event('provon.guard.tool-call-denylist')]),
        ],
      },
      {
        trace_id: 'a',
        started_at: 100,
        span_count: 1,
        span_events: [JSON.stringify([event('provon.guard.pii')])],
      },
    ];
    const executor: TelemetryQueryExecutor = {
      async execute<T>() {
        return { rows: rows as T[] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
      sqlDialect: basinSqlTelemetrySqlDialect,
    });
    const range = { startMs: 0, endMs: 200 };
    const filters = [
      {
        type: 'arrayOptions' as const,
        column: 'guardrail_rules',
        operator: 'any of' as const,
        value: ['provon.guard.pii'],
      },
    ];
    expect(
      (await service.listTraces('p', { range, filters, limit: 1 })).map((trace) => trace.trace_id),
    ).toEqual(['b']);
    expect(
      (
        await service.listTraces('p', {
          range,
          filters,
          limit: 1,
          cursor: { startedAt: 100, traceId: 'b' },
        })
      ).map((trace) => trace.trace_id),
    ).toEqual(['a']);
    expect(
      (await service.getGuardrailStats('p', { range, pluginIds: ['provon.guard.pii'] })).rules,
    ).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 2, traceCount: 2 }]);
    expect(
      (await service.getTraceStats('p', { range, filters, bucketMs: 200 })).buckets[0]?.trace_count,
    ).toBe(2);
    expect(
      (
        await service.listTraces('p', {
          range,
          filters: [
            {
              ...filters[0]!,
              operator: 'all of',
              value: ['provon.guard.pii', 'provon.guard.tool-call-denylist'],
            },
          ],
        })
      ).map((trace) => trace.trace_id),
    ).toEqual(['b']);
    expect(
      await service.listTraces('p', {
        range,
        filters: [{ ...filters[0]!, operator: 'all of', value: [] }],
      }),
    ).toEqual([]);
  });
  it('deduplicates requested guardrail plugin ids before compiling summary branches', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T>(query) {
        queries.push(query);
        return {
          rows: [{ plugin_id: 'provon.guard.pii', hit_count: 3, trace_count: 2 }] as T[],
        };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({ executor });

    const stats = await service.getGuardrailStats('p', {
      range: { startMs: 0, endMs: 1000 },
      pluginIds: ['provon.guard.pii', 'provon.guard.pii'],
    });

    expect(stats.rules).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 3, traceCount: 2 }]);
    const sql = queries[0]!.sql;
    expect(sql.match(/AS plugin_id/g)).toHaveLength(1);
    expect(sql).not.toContain('UNION ALL');
    expect(queries[0]!.params.filter((value) => value === 'provon.guard.pii')).toHaveLength(1);
  });

  it('returns an empty rule set without querying when no plugin ids were requested', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
    });

    await expect(
      service.getGuardrailStats('p', { range: { startMs: 0, endMs: 1000 }, pluginIds: [] }),
    ).resolves.toEqual({ range: { startMs: 0, endMs: 1000 }, rules: [] });
    expect(queries).toHaveLength(0);
  });

  it('rejects malformed plugin ids before compiling any query', async () => {
    const queries: CompiledSqlQuery[] = [];
    const service = createDuckDBTelemetrySummaryQueryService({
      executor: recordingExecutor(queries),
    });

    await expect(
      service.getGuardrailStats('p', {
        range: { startMs: 0, endMs: 1000 },
        pluginIds: ['provon.guard.Bad-Id'],
      }),
    ).rejects.toThrow('Invalid guardrail plugin id');
    expect(queries).toHaveLength(0);
  });

  it('reduces append-only guardrail hits per requested plugin, zero-filling absent rules', async () => {
    const match = (id: string) => ({
      name: 'provon.guard.match',
      time_ms: 100,
      attributes: { 'provon.guard.plugin.id': id },
    });
    const rows = [
      {
        trace_id: 'b',
        started_at: 100,
        span_count: 2,
        span_events: [
          JSON.stringify([match('provon.guard.pii')]),
          JSON.stringify([match('provon.guard.tool-call-denylist')]),
        ],
      },
      {
        trace_id: 'a',
        started_at: 100,
        span_count: 1,
        span_events: [JSON.stringify([match('provon.guard.pii')])],
      },
      { trace_id: 'clean', started_at: 100, span_count: 1, span_events: ['[]'] },
    ];
    const executor: TelemetryQueryExecutor = {
      async execute<T>() {
        return { rows: rows as T[] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });
    const range = { startMs: 0, endMs: 1000 };

    await expect(
      service.getGuardrailStats('p', { range, pluginIds: ['provon.guard.pii'] }),
    ).resolves.toEqual({
      range,
      rules: [{ pluginId: 'provon.guard.pii', hitCount: 2, traceCount: 2 }],
    });
    await expect(
      service.getGuardrailStats('p', { range, pluginIds: ['provon.guard.missing'] }),
    ).resolves.toEqual({
      range,
      rules: [{ pluginId: 'provon.guard.missing', hitCount: 0, traceCount: 0 }],
    });
  });

  it('buckets append-only trace statistics by event time and flags error traces', async () => {
    const rows = [
      {
        trace_id: 'early',
        started_at: 150,
        span_count: 1,
        error_span_count: 0,
        span_events: ['[]'],
      },
      {
        trace_id: 'late-error',
        started_at: 350,
        span_count: 1,
        error_span_count: 1,
        span_events: ['[]'],
      },
    ];
    const executor: TelemetryQueryExecutor = {
      async execute<T>() {
        return { rows: rows as T[] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });

    const range = { startMs: 0, endMs: 400 };
    const stats = await service.getTraceStats('p', { range, bucketMs: 200 });

    expect(stats).toEqual({
      start_ms: 0,
      end_ms: 400,
      bucket_ms: 200,
      buckets: [
        { bucket_start_ms: 0, trace_count: 1, error_trace_count: 0 },
        { bucket_start_ms: 200, trace_count: 1, error_trace_count: 1 },
      ],
      issue_counts: { all: 2, errors: 1, guardrails: 0 },
    });

    const errorStats = await service.getTraceStats('p', {
      range,
      bucketMs: 200,
      issue: 'errors',
    });

    expect(errorStats.buckets).toEqual([
      { bucket_start_ms: 200, trace_count: 1, error_trace_count: 1 },
    ]);
    expect(errorStats.issue_counts).toEqual({ all: 2, errors: 1, guardrails: 0 });
  });

  it('compiles summary trace list queries with project scope, cursor and stable ordering', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T>(query) {
        queries.push(query);
        return {
          rows: [
            {
              trace_id: 'trace_1',
              started_at: 10,
              span_count: 1,
              error_span_count: 0,
              guardrail_hits: {},
              input_tokens: 0,
              output_tokens: 0,
            },
          ] as T[],
        };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({ executor });

    const first = await service.listTraces('p', { limit: 25 });
    expect(first).toHaveLength(1);
    expect(first[0]?.trace_id).toBe('trace_1');
    expect(queries[0]!.params).toContain('p');
    expect(queries[0]!.sql).toContain('ORDER BY started_at DESC, trace_id DESC');
    expect(queries[0]!.sql).toContain('LIMIT');

    await service.listTraces('p', { cursor: { startedAt: 100, traceId: 'cursor-trace' } });
    const cursorSql = queries[1]!.sql.replace(/\s+/g, ' ');
    expect(cursorSql).toMatch(
      /\(started_at < \$\d+ OR \(started_at = \$\d+ AND trace_id < \$\d+\)\)/,
    );
    expect(queries[1]!.params).toEqual(expect.arrayContaining([100, 'cursor-trace']));
  });

  it('rejects missing events and over-budget results rather than returning partial hits', async () => {
    let rows: Record<string, unknown>[] = [{ trace_id: 'a', span_count: 1, span_events: [null] }];
    const executor: TelemetryQueryExecutor = {
      async execute<T>() {
        return { rows: rows as T[] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });
    await expect(service.listTraces('p')).rejects.toThrow('events');
    rows = Array.from({ length: 10_001 }, () => ({ span_count: 0, span_events: [] }));
    await expect(service.listTraces('p')).rejects.toThrow('trace budget');
  });
});
