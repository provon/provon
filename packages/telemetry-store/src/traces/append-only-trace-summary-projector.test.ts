import { describe, expect, it } from 'vitest';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { eventDateFromMs } from '../duckdb/sql.js';
import { createTraceSummaryProjector } from './append-only-trace-summary-projector.js';

describe('TraceSummaryProjector', () => {
  it('does not query when no dirty trace ids remain after normalization', async () => {
    const executor = new FakeExecutor([]);
    const projection = createTraceSummaryProjector({ executor });

    await expect(projection.projectTraceSummaryRows(projectId, [' ', ''])).resolves.toEqual([]);
    expect(executor.queries).toEqual([]);
  });

  it('does not query full summary projections when no dirty trace ids remain', async () => {
    const executor = new FakeExecutor([]);
    const projection = createTraceSummaryProjector({ executor });

    await expect(
      projection.projectTraceSummaries(projectId, [{ traceId: ' ' }, { traceId: '' }]),
    ).resolves.toEqual([]);
    expect(executor.queries).toEqual([]);
  });

  it('reduces per-span matches before persisting a summary', async () => {
    const executor = new FakeExecutor([
      [
        traceSummaryProjectionRow({
          span_events: [
            JSON.stringify([matchEvent('provon.guard.pii'), matchEvent('provon.guard.pii')]),
            JSON.stringify([matchEvent('provon.guard.pii'), matchEvent('provon.guard.old-rule')]),
          ],
        }),
      ],
    ]);
    const projection = createTraceSummaryProjector({ executor });
    const rows = await projection.projectTraceSummaryRows(projectId, ['trace_1']);
    expect(JSON.parse(rows[0]!.guardrail_hits)).toEqual({
      'provon.guard.pii': 3,
      'provon.guard.old-rule': 1,
    });
  });

  it('projects trace summary writable rows from unique-key spans', async () => {
    const executor = new FakeExecutor([[traceSummaryProjectionRow()]]);
    const projection = createTraceSummaryProjector({ executor });

    const rows = await projection.projectTraceSummaryRows(projectId, [' trace_1 ', 'trace_1']);

    expect(executor.queries).toHaveLength(1);
    expect(executor.queries[0]?.sql).toContain('FROM "spans"');
    expect(executor.queries[0]?.sql).not.toContain('"deduped_spans" AS');
    expect(executor.queries[0]?.sql).not.toContain('INSERT OR REPLACE');
    expect(executor.queries[0]?.sql).not.toContain('DELETE FROM');
    expect(executor.queries[0]?.params).toEqual(['provon.diagnostics', 'project_1', 'trace_1']);
    expect(rows).toEqual([traceSummaryWritableRow()]);
  });

  it('projects trace summaries from append-only spans through the deduped logical table', async () => {
    const executor = new FakeExecutor([[traceSummaryProjectionRow({ span_count: '1' })]]);
    const projection = createTraceSummaryProjector({
      executor,
      tableShape: 'append-only',
      spansTable: 'otel.spans',
    });

    await projection.projectTraceSummaryRows(projectId, ['trace_2', 'trace_3']);

    const query = executor.queries[0];
    expect(query?.sql).toContain('"deduped_spans" AS');
    expect(query?.sql).toContain('row_number() OVER');
    expect(query?.sql).toContain('FROM "otel"."spans"');
    expect(query?.sql).toContain('FROM "deduped_spans"');
    expect(query?.sql).not.toContain('event_date >=');
    expect(query?.sql).not.toContain('event_date <=');
    expect(query?.sql).toContain(
      `array_agg(DISTINCT coalesce(environment, 'default')) AS environments`,
    );
    expect(query?.sql).toContain('PARTITION BY project_id, id');
    const compiledSql = query?.sql ?? '';
    expect(compiledSql.indexOf('trace_id IN')).toBeLessThan(compiledSql.indexOf(') ranked_spans'));
    expect(compiledSql).not.toContain('UNION ALL');
    expect(query?.params).toEqual([
      'project_1',
      'trace_2',
      'trace_3',
      'provon.diagnostics',
      'project_1',
    ]);
  });

  it('does not let event-date batching truncate cross-date traces', async () => {
    const executor = new FakeExecutor([[traceSummaryProjectionRow()]]);
    const projection = createTraceSummaryProjector({
      executor,
      tableShape: 'append-only',
      spansTable: 'otel.spans',
    });

    await projection.projectTraceSummaryRows(projectId, ['trace_2', 'trace_3']);

    const query = executor.queries[0];
    expect(query?.sql).not.toContain('event_date >=');
    expect(query?.sql).not.toContain('event_date <=');
    expect(query?.sql).not.toContain('UNION ALL');
    expect(query?.params).toEqual([
      'project_1',
      'trace_2',
      'trace_3',
      'provon.diagnostics',
      'project_1',
    ]);
  });

  it('does not build a UNION ALL target CTE for large dirty trace batches', async () => {
    const executor = new FakeExecutor([[traceSummaryProjectionRow({ span_count: '1' })]]);
    const projection = createTraceSummaryProjector({
      executor,
      tableShape: 'append-only',
      spansTable: 'otel.spans',
    });
    const traceIds = Array.from({ length: 100 }, (_, index) => `trace_${index}`);

    await projection.projectTraceSummaries(
      projectId,
      traceIds.map((traceId) => ({ traceId })),
    );

    const [, projectionQuery] = executor.queries;
    for (const query of executor.queries) {
      expect(query?.sql ?? '').not.toContain('UNION ALL');
      expect(query?.sql ?? '').not.toContain('target_trace_ids');
    }
    expect(projectionQuery?.sql).toContain('trace_id IN');
  });

  it('uses existing summary bounds and the dirty event date to prune append-only span partitions', async () => {
    const executor = new FakeExecutor([
      [{ started_at: Date.UTC(2026, 6, 15), finished_at: Date.UTC(2026, 6, 16) }],
      [traceSummaryProjectionRow()],
    ]);
    const projection = createTraceSummaryProjector({
      executor,
      tableShape: 'append-only',
      spansTable: 'otel.spans',
      traceSummariesTable: 'otel.trace_summaries',
    });

    await projection.projectTraceSummaries(projectId, [
      { traceId: 'trace_2', eventDate: eventDateFromMs(Date.UTC(2026, 6, 17)) },
    ]);

    expect(executor.queries).toHaveLength(2);
    expect(executor.queries[0]?.sql).toContain('FROM "otel"."trace_summaries"');
    expect(executor.queries[1]?.sql).toContain('FROM "otel"."spans"');
    expect(executor.queries[1]?.sql).toContain('event_date >=');
    expect(executor.queries[1]?.sql).toContain('event_date <=');
    expect(executor.queries[1]?.params).toContain('2026-07-15');
    expect(executor.queries[1]?.params).toContain('2026-07-17');
  });
});

const projectId = 'project_1';
const matchEvent = (pluginId: string) => ({
  name: 'provon.guard.match',
  time_ms: 100,
  attributes: { 'provon.guard.plugin.id': pluginId },
});

class FakeExecutor implements TelemetryQueryExecutor {
  readonly queries: CompiledSqlQuery[] = [];
  private rowBatchIndex = 0;

  constructor(private readonly rowBatches: readonly Record<string, unknown>[][]) {}

  async execute<T = Record<string, unknown>>(query: CompiledSqlQuery): Promise<{ rows: T[] }> {
    this.queries.push(query);
    const rows = this.rowBatches[this.rowBatchIndex] ?? [];
    this.rowBatchIndex += 1;
    return { rows: rows as T[] };
  }
}

function traceSummaryProjectionRow(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    project_id: 'project_1',
    trace_id: 'trace_1',
    root_span_id: 'span_root',
    root_span_name: 'root span',
    root_span_started_at: '100',
    started_at: '100',
    finished_at: '150',
    duration_ms: '50',
    span_count: '2',
    error_span_count: '0',
    status: 'OK',
    user_id: 'user_1',
    user_hash: '',
    conversation_id: 'conversation_1',
    environments: ['production'],
    types: ['llm'],
    models: ['gpt-4o-mini'],
    providers: [],
    agents: ['agent_1'],
    workflows: null,
    tools: ['search'],
    input_tokens: '10',
    output_tokens: '20',
    reasoning_output_tokens: '1',
    cache_creation_input_tokens: '2',
    cache_read_input_tokens: '3',
    tool_span_count: '2',
    total_cost_usd: '0.04',
    input_preview: 'hello',
    output_preview: 'world',
    first_ingested_at: '101',
    last_ingested_at: '151',
    updated_at: null,
    ...overrides,
    span_events:
      overrides['span_events'] ??
      Array.from({ length: Number(overrides['span_count'] ?? 2) }, () => '[]'),
  };
}

function traceSummaryWritableRow(): Record<string, unknown> {
  return {
    project_id: 'project_1',
    event_date: '1970-01-01',
    trace_id: 'trace_1',
    root_span_id: 'span_root',
    root_span_name: 'root span',
    root_span_started_at: 100,
    started_at: 100,
    finished_at: 150,
    duration_ms: 50,
    span_count: 2,
    error_span_count: 0,
    status: 'OK',
    user_id: 'user_1',
    user_hash: null,
    conversation_id: 'conversation_1',
    environments: ['production'],
    types: ['llm'],
    models: ['gpt-4o-mini'],
    providers: null,
    agents: ['agent_1'],
    workflows: null,
    tools: ['search'],
    guardrail_hits: '{}',
    input_tokens: 10,
    output_tokens: 20,
    reasoning_output_tokens: 1,
    cache_creation_input_tokens: 2,
    cache_read_input_tokens: 3,
    tool_span_count: 2,
    total_cost_usd: 0.04,
    input_preview: 'hello',
    output_preview: 'world',
    first_ingested_at: 101,
    last_ingested_at: 151,
    updated_at: 151,
  };
}
