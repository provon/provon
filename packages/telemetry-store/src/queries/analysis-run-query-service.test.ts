import { describe, expect, it } from 'vitest';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { createDuckDBAnalysisRunQueryService } from './analysis-run-query-service.js';
import { basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

function rawSpan(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    trace_id: 'trace-1',
    span_id: 'span-1',
    attributes: {
      'provon.derived.kind': 'conversation_analysis_run',
      'provon.analysis.job.id': 'job-1',
      'provon.analysis.job.kind': 'knowledge.extraction',
      'provon.analysis.job.origin': 'automatic',
      'provon.analysis.job.attempt': 1,
      'provon.analysis.target.kind': 'goals',
      'provon.analysis.target.ids': ['goal-1'],
      'provon.analysis.status': 'completed',
      'provon.analysis.result_count': 1,
      'provon.analysis.candidate_count': 2,
      'provon.analysis.items_created': 1,
      'provon.analysis.items_merged': 1,
      ...overrides,
    },
  });
}

describe('DuckDBAnalysisRunQueryService', () => {
  it('projects run spans from nested attributes and keeps domain metrics', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        if (queries.length === 1) {
          return {
            rows: [
              {
                trace_id: 'trace-1',
                span_id: 'span-1',
                conversation_id: 'conversation-1',
                start_ms: 100,
                end_ms: 300,
                raw_span_json: rawSpan({}),
              },
            ],
          };
        }
        return { rows: [{ run_status: 'completed', count: 1 }] };
      },
    };
    const service = createDuckDBAnalysisRunQueryService({ executor });

    const page = await service.listAnalysisRuns('project-1', {
      jobKind: 'knowledge.extraction',
      targetId: 'goal-1',
      status: 'completed',
      limit: 20,
      offset: 0,
    });

    expect(page.counts).toEqual({ total: 1, completed: 1, skipped: 0, failed: 0 });
    expect(page.runs).toHaveLength(1);
    expect(page.runs[0]).toMatchObject({
      spanId: 'span-1',
      traceId: 'trace-1',
      conversationId: 'conversation-1',
      jobId: 'job-1',
      jobKind: 'knowledge.extraction',
      origin: 'automatic',
      targetIds: ['goal-1'],
      status: 'completed',
      resultCount: 1,
      startedAt: 100,
      finishedAt: 300,
      durationMs: 200,
    });
    expect(page.runs[0]?.attributes).toEqual({
      candidate_count: 2,
      items_created: 1,
      items_merged: 1,
    });

    const sql = queries.map((query) => query.sql).join('\n');
    // Attribute paths must navigate the nested `attributes` object of raw_span_json.
    expect(sql).toContain('$."attributes"."provon.derived.kind"');
    expect(sql).toContain('$."attributes"."provon.analysis.job.kind"');
    expect(sql).toContain('$."attributes"."provon.analysis.target.ids"');
    expect(queries[0]?.params).toEqual([
      'project-1',
      'provon.diagnostics',
      'conversation_analysis_run',
      'knowledge.extraction',
      'completed',
      '%"goal-1"%',
      20,
      0,
    ]);
  });

  it('binds an exact diagnostic job id as a SQL parameter, not text interpolation', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    await createDuckDBAnalysisRunQueryService({ executor }).listAnalysisRuns('project', {
      jobKind: 'diagnostic.rule',
      jobId: "job' OR 1=1 --",
      limit: 1,
    });
    expect(queries[0]!.sql).toContain('$."attributes"."provon.analysis.job.id"');
    expect(queries[0]!.sql).not.toContain("job' OR 1=1 --");
    expect(queries[0]!.params).toContain("job' OR 1=1 --");
  });

  it('pages full R2 diagnostic payloads without JSON scalar limits and keeps counts before status filtering', async () => {
    const queries: CompiledSqlQuery[] = [];
    const row = (spanId: string, status: string, target = 'goal-1') => ({
      trace_id: 'trace-1',
      span_id: spanId,
      conversation_id: 'conversation-1',
      start_ms: 100,
      end_ms: 300,
      raw_span_json: rawSpan({
        'provon.analysis.status': status,
        'provon.analysis.target.ids': [target],
        'exception.message': 'x'.repeat(4000),
      }),
    });
    const first = Array.from({ length: 200 }, (_, i) =>
      row(`span-${String(999 - i)}`, i % 2 ? 'failed' : 'completed'),
    );
    const second = [row('span-700', 'completed'), row('span-699', 'completed', 'goal-11')];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: queries.length === 1 ? first : second };
      },
    };
    const result = await createDuckDBAnalysisRunQueryService({
      executor,
      tableShape: 'append-only',
      sqlDialect: basinSqlTelemetrySqlDialect,
    }).listAnalysisRuns('project', {
      jobKind: 'knowledge.extraction',
      jobId: 'job-1',
      targetId: 'goal-1',
      status: 'completed',
      limit: 2,
      offset: 99,
      startMs: 0,
      endMs: 1000,
    });
    expect(result.counts).toEqual({ total: 201, completed: 101, failed: 100, skipped: 0 });
    expect(result.runs.map((run) => run.spanId)).toEqual(['span-801', 'span-700']);
    expect(result.runs[0]?.errorMessage).toHaveLength(4000);
    expect(queries).toHaveLength(2);
    const text = queries.map((query) => query.sql).join('\n');
    expect(text).not.toMatch(/json_as_text|json_extract|OFFSET/);
    expect(queries[0]?.params).toContain('provon.diagnostics');
    expect(queries[0]?.params).toContain(200);
    expect(queries[1]?.params).toContain('span-800');
  });

  it('surfaces failed runs with their exception message', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        return {
          rows: [
            {
              trace_id: 'trace-2',
              span_id: 'span-2',
              conversation_id: null,
              start_ms: 10,
              end_ms: 20,
              raw_span_json: rawSpan({
                'provon.analysis.job.id': 'job-2',
                'provon.analysis.status': 'failed',
                'provon.analysis.result_count': 0,
                'provon.analysis.candidate_count': 0,
                'provon.analysis.items_created': 0,
                'provon.analysis.items_merged': 0,
                'exception.message': 'model timed out',
              }),
            },
          ],
        };
      },
    };
    const service = createDuckDBAnalysisRunQueryService({ executor });

    const page = await service.listAnalysisRuns('project-1', {
      jobKind: 'knowledge.extraction',
    });

    expect(page.runs[0]).toMatchObject({
      status: 'failed',
      errorMessage: 'model timed out',
      durationMs: 10,
    });
  });
});
