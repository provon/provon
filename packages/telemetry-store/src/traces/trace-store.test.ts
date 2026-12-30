import { describe, expect, it } from 'vitest';
import { OTelSpanSchema } from '@provon/telemetry-schema';

import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { DuckDBTraceStore } from './trace-store.js';
import type { SpanProjectionListRow, SpanRow, TraceSpanProjectionRow } from './trace-read-model.js';

const TEST_PROJECT_ID = 'protest';

describe('DuckDBTraceStore', () => {
  it('appends spans without refreshing summaries on append', async () => {
    const queries: CompiledSqlQuery[] = [];
    let transactionCalls = 0;
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        throw new Error(`appendSpans should use the transaction executor: ${query.sql}`);
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(txExecutor);
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await store.appendSpans(TEST_PROJECT_ID, [
      prepareTelemetrySpanForWrite(
        OTelSpanSchema.parse({
          trace_id: 'trace_1',
          span_id: 'span_1',
          name: 'root',
          start_ms: 1,
          end_ms: 2,
        }),
      ),
    ]);

    expect(transactionCalls).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('INSERT OR REPLACE INTO "spans"');
    expect(queries[0]?.sql).toContain('"raw_span_json"');
    expect(queries[0]?.sql).toContain('"cost_metadata_json"');
    expect(queries.map((query) => query.sql).join('\n')).not.toContain('trace_summaries');
    expect(queries.map((query) => query.sql).join('\n')).not.toContain('time_bucket_aggregates');
  });

  it.each(['unique-key', 'append-only'] as const)(
    'queries spans of one task run by exact task_run_id and decodes their payloads (%s storage)',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const prepared = prepareTelemetrySpanForWrite(
        OTelSpanSchema.parse({
          trace_id: 'trace_shared',
          span_id: 'span_run_2',
          name: 'chat',
          start_ms: 200,
          end_ms: 250,
          conversation_id: 'claude-code:s1',
          attributes: { 'provon.task.id': 'task-1', 'provon.task.run.id': 'run-2' },
        }),
      );
      const row = {
        project_id: 'protest',
        trace_id: 'trace_shared',
        span_id: 'span_run_2',
        parent_span_id: null,
        name: 'chat',
        kind: 'INTERNAL',
        start_ms: 200,
        end_ms: 250,
        status: 'UNSET',
        raw_span_json: prepared.sourceSpan ? JSON.stringify(prepared.sourceSpan) : null,
        user_id: null,
        conversation_id: 'claude-code:s1',
        events_json: '[]',
        input_cost_usd: null,
        output_cost_usd: null,
        reasoning_output_cost_usd: null,
        cache_creation_input_cost_usd: null,
        cache_read_input_cost_usd: null,
        total_cost_usd: null,
        cost_metadata_json: null,
        matched_model_name: null,
        pricing_source: null,
      };
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [row] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      const result = await store.listTaskRunSpans('protest', 'run-2', {
        budget: { maxSpans: 10 },
        payloadTier: 'full',
      });

      expect(queries).toHaveLength(1);
      expect(queries[0]!.sql).toContain('s.task_run_id =');
      expect(queries[0]!.sql).toContain('ORDER BY s.start_ms ASC, s.span_id ASC');
      expect(queries[0]!.sql).not.toContain('LIKE');
      expect(queries[0]!.params).toContain('run-2');
      if (tableShape === 'append-only') {
        // The run filter must restrict the dedupe window instead of ranking
        // every span of the project before filtering.
        const sql = queries[0]!.sql;
        const dedupeCte = sql.slice(
          sql.indexOf('"deduped_spans" AS'),
          sql.indexOf('WHERE __provon_row_rank = 1'),
        );
        expect(dedupeCte).toContain('task_run_id IN');
      }
      expect(result.truncated).toBe(false);
      expect(result.spans).toHaveLength(1);
      expect(result.spans[0]!.attributes['provon.task.run.id']).toBe('run-2');
    },
  );

  it('resolves root span ids for many traces in one grouped read', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return {
          rows: [
            { trace_id: 'trace_1', root_span_id: 'root_1' },
            { trace_id: 'trace_2', root_span_id: null },
          ],
        };
      },
    };
    const store = new DuckDBTraceStore({ executor, tableShape: 'append-only' });

    const roots = await store.getTraceRootSpanIds(TEST_PROJECT_ID, [
      'trace_1',
      'trace_2',
      'trace_1',
    ]);

    expect(roots.get('trace_1')).toBe('root_1');
    expect(roots.get('trace_2')).toBeNull();
    expect(queries).toHaveLength(1);
    const sql = normalizeSql(queries[0]!.sql);
    expect(sql).toContain('GROUP BY trace_id');
    expect(sql).toContain('trace_id IN (');
    expect(sql).toContain('parent_span_id IS NULL OR parent_span_id =');
    expect(sql).toContain('scope_name IS DISTINCT FROM');
    expect(queries[0]!.params).toContain('provon.checks');
    // Each trace id binds once in the dedupe scope and once in the outer filter.
    const params = queries[0]!.params as unknown[];
    expect(params.filter((p) => p === 'trace_1')).toHaveLength(2);
    expect(params.filter((p) => p === 'trace_2')).toHaveLength(2);
  });

  it('refreshes only trace summaries for dirty traces', async () => {
    const queries: CompiledSqlQuery[] = [];
    let transactionCalls = 0;
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(executor);
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await store.materializeSummariesForTraceIds(TEST_PROJECT_ID, ['trace_1']);

    const sql = queries.map((query) => query.sql).join('\n');
    expect(sql).toContain('DELETE FROM "trace_summaries"');
    expect(sql).toContain('array_agg(events_json) AS span_events');
    expect(sql).not.toContain('UNNEST');
    expect(sql).not.toContain('time_bucket_aggregates');
    expect(transactionCalls).toBe(1);
  });

  it('rejects trace mutations without transaction support', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('mutation must not execute outside a transaction');
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await expect(
      store.materializeSummariesForTraceIds(TEST_PROJECT_ID, ['trace_1']),
    ).rejects.toThrow(
      'materializeTraceSummaries requires a telemetry executor with transaction support',
    );
    await expect(store.clear(TEST_PROJECT_ID)).rejects.toThrow(
      'clearSpans requires a telemetry executor with transaction support',
    );
  });

  it.each(['unique-key', 'append-only'] as const)(
    'loads full payloads only for selected trace/span keys from %s storage',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await store.listTraceSpansByKeys(TEST_PROJECT_ID, [
        { traceId: 'trace_1', spanId: 'span_1' },
        { traceId: 'trace_2', spanId: 'span_2' },
      ]);

      expect(queries).toHaveLength(1);
      const sql = queries[0]?.sql ?? '';
      expect(sql).toContain('raw_span_json');
      expect(sql).toMatch(/(?:s\.)?trace_id\s*=\s*\$\d+\s+AND\s+(?:s\.)?span_id\s*=\s*\$\d+/);
      expect(queries[0]?.params).toEqual(
        expect.arrayContaining([TEST_PROJECT_ID, 'trace_1', 'span_1', 'trace_2', 'span_2']),
      );
      if (tableShape === 'append-only') {
        expect(sql).toContain('"deduped_spans" AS');
        // Key restriction is inside the append-only source CTE, before row ranking.
        expect(sql.indexOf('trace_id =')).toBeLessThan(sql.indexOf('__provon_row_rank = 1'));
      }
    },
  );

  it.each(['unique-key', 'append-only'] as const)(
    'loads one span by conversation id and span id from %s storage',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await store.getConversationSpan(TEST_PROJECT_ID, 'conv_1', 'span_1');

      expect(queries).toHaveLength(1);
      const sql = queries[0]?.sql ?? '';
      expect(sql).toContain('raw_span_json');
      expect(sql).toMatch(
        /(?:s\.)?conversation_id\s*=\s*\$\d+\s+AND\s+(?:s\.)?span_id\s*=\s*\$\d+/,
      );
      expect(queries[0]?.params).toEqual(
        expect.arrayContaining([TEST_PROJECT_ID, 'conv_1', 'span_1']),
      );
      if (tableShape === 'append-only') {
        expect(sql).toContain('"deduped_spans" AS');
      }
    },
  );

  it.each(['unique-key', 'append-only'] as const)(
    'loads full payloads for a trace batch from %s storage',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['trace_1', 'trace_2'], {
        budget: { maxSpans: 500 },
      });

      expect(queries).toHaveLength(1);
      expect(queries[0]?.sql).toContain('trace_id IN');
      // The budget is pushed into SQL, not applied after the rows come back.
      expect(queries[0]?.sql).toContain('LIMIT');
      expect(queries[0]?.sql).toContain('raw_span_json');
      expect(queries[0]?.params).toEqual(
        expect.arrayContaining([TEST_PROJECT_ID, 'trace_1', 'trace_2']),
      );
      if (tableShape === 'append-only') {
        expect(queries[0]?.sql).toContain('"deduped_spans" AS');
        expect(queries[0]?.sql).not.toContain('"deduped_trace_summaries" AS');
      }
    },
  );

  it.each(['unique-key', 'append-only'] as const)(
    'pushes an optional time range into span reads (%s storage)',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });
      const range = {
        startMs: Date.UTC(2026, 10, 1),
        endMs: Date.UTC(2026, 10, 2),
      };

      await store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['trace_1'], {
        payloadTier: 'outline',
        budget: { maxSpans: 100 },
        range,
      });
      await store.getSpan(TEST_PROJECT_ID, 'trace_1', 'span_1', { range });

      expect(queries).toHaveLength(2);
      for (const query of queries) {
        expect(query.sql).toMatch(/start_ms\s*>=/);
        expect(query.sql).toMatch(/event_date\s*>=/);
        expect(query.params).toEqual(
          expect.arrayContaining([range.startMs, range.endMs, '2026-11-01', '2026-11-02']),
        );
      }
    },
  );

  it.each(['unique-key', 'append-only'] as const)(
    'orders a priority trace before surrounding context under the span budget (%s storage)',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['trace_1', 'trace_anchor'], {
        payloadTier: 'outline',
        budget: { maxSpans: 10 },
        priorityTraceId: 'trace_anchor',
      });

      expect(queries).toHaveLength(1);
      expect(queries[0]?.sql).toMatch(
        /ORDER BY CASE WHEN s\.trace_id = .* THEN 0 ELSE 1 END, s\.trace_id ASC/,
      );
      expect(queries[0]?.params).toContain('trace_anchor');
    },
  );

  it.each(['unique-key', 'append-only'] as const)(
    'keeps raw payloads only for semantic spans at the outline tier (%s storage)',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['trace_1'], {
        payloadTier: 'outline',
        budget: { maxSpans: 500 },
      });

      expect(queries).toHaveLength(1);
      const sql = queries[0]?.sql ?? '';
      // raw_span_json is conditionally projected: a CASE WHEN over the GenAI
      // semantic hot columns, never an unconditional read of the big JSON.
      expect(sql).toMatch(/CASE\s+WHEN[\s\S]*THEN\s+[a-z_."]*raw_span_json[\s\S]*ELSE\s+NULL/);
      expect(sql).toContain('operation_name');
      // The hot cost/token columns are still selected so summaries keep usage.
      expect(sql).toContain('total_cost_usd');
      if (tableShape === 'append-only') {
        expect(sql).toContain('"deduped_spans" AS');
      }
    },
  );

  it('lists spans without selecting raw payload columns by default', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return {
          rows: [
            {
              events_json: '[]',
              trace_id: 'trace_1',
              span_id: 'span_1',
              parent_span_id: null,
              name: 'root',
              kind: 'SERVER',
              start_ms: 1,
              end_ms: 2,
              status: 'OK',
              user_id: 'user_1',
              user_hash: null,
              conversation_id: 'conversation_1',
              scope_name: 'scope',
              span_type: 'inference',
              operation_name: 'chat',
              provider_name: 'openai',
              request_model: 'gpt-4o-mini',
              response_model: 'gpt-4o-mini',
              agent_id: null,
              agent_name: null,
              workflow_name: null,
              tool_name: null,
              tool_type: null,
              data_source_id: null,
              output_type: 'text',
              server_address: null,
              response_id: null,
              stream: false,
              error_type: null,
              input_tokens: 12,
              output_tokens: 7,
              reasoning_output_tokens: null,
              cache_creation_input_tokens: null,
              cache_read_input_tokens: null,
              input_cost_usd: null,
              output_cost_usd: null,
              reasoning_output_cost_usd: null,
              cache_creation_input_cost_usd: null,
              cache_read_input_cost_usd: null,
              total_cost_usd: 0.001,
              matched_model_name: null,
              pricing_source: 'default',
            },
          ],
        };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const result = await store.listSpans(TEST_PROJECT_ID);
    const spans = result.spans;

    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes).toEqual({});
    expect(spans[0]?.gen_ai?.request.model).toBe('gpt-4o-mini');
    expect(spans[0]?.gen_ai?.usage.input_tokens).toBe(12);
    expect(queries[0]?.sql).not.toContain('raw_span_json');
  });

  it('loads a trace overview from summaries and pages span summaries with a cursor', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        if (query.sql.includes('FROM "trace_summaries"')) {
          return {
            rows: [
              {
                events_json: '[]',
                trace_id: 'trace_1',
                root_span_id: 'span_root',
                root_span_name: 'root',
                started_at: 10,
                finished_at: 50,
                duration_ms: 40,
                span_count: 9,
                error_span_count: 1,
                total_cost_usd: 0.25,
                event_date: '1970-01-01',
                environments: ['production'],
                types: ['inference'],
                models: ['gpt-4o-mini'],
                providers: ['openai'],
                user_id: 'user_1',
                conversation_id: 'conversation_1',
              },
            ],
          };
        }
        if (query.sql.includes('FROM "spans"')) {
          return {
            rows: [
              spanProjectionRow({
                span_id: 'span_a',
                start_ms: 10,
                input_tokens: 3,
                input_cost_usd: 0.0003,
                total_cost_usd: 0.0003,
              }),
              spanProjectionRow({ span_id: 'span_b', start_ms: 20, output_tokens: 5 }),
            ],
          };
        }
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const overview = await store.getTraceOverview(TEST_PROJECT_ID, 'trace_1', {
      spanLimit: 1,
    });

    expect(overview.summary).toMatchObject({
      traceId: 'trace_1',
      rootSpanId: 'span_root',
      spanCount: 9,
      errorSpanCount: 1,
      modelId: 'gpt-4o-mini',
    });
    expect(overview.spanSummaries).toHaveLength(1);
    expect(overview.spanSummaries[0]).toMatchObject({
      spanId: 'span_a',
      inputTokens: 3,
      inputCostUsd: 0.0003,
      totalCostUsd: 0.0003,
    });
    expect(overview.hasMoreSpans).toBe(true);
    expect(overview.nextSpanCursor).toBe('10\tspan_a');
    expect(queries.map((query) => query.sql).join('\n')).not.toContain('count(*) AS span_count');
    expect(queries.filter((query) => query.sql.includes('FROM "spans"'))).toHaveLength(1);
    const overviewSpanQuery = queries.find((query) => query.sql.includes('FROM "spans"'))?.sql;
    expect(overviewSpanQuery).toContain('input_cost_usd');
    expect(overviewSpanQuery).toContain('cache_read_input_cost_usd');
    expect(overviewSpanQuery).toContain('LIMIT');

    queries.length = 0;
    await store.getTraceOverview(TEST_PROJECT_ID, 'trace_1', {
      spanLimit: 1,
      spanCursor: '10\tspan_a',
    });

    const spanQuery = queries.find((query) => query.sql.includes('FROM "spans"'));
    expect(spanQuery?.sql).toContain('start_ms >');
    expect(spanQuery?.sql).not.toContain('OFFSET');
  });

  it('reads an append-only trace tree in one query without clipping spans to the summary day', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return {
          rows: [
            {
              summary_trace_id: 'trace_1',
              summary_event_date: '1970-01-01',
              summary_root_span_id: 'span_root',
              summary_root_span_name: 'root',
              summary_started_at: 10,
              summary_finished_at: 20,
              summary_duration_ms: 10,
              summary_span_count: 1,
              summary_error_span_count: 0,
              summary_total_cost_usd: 0.001,
              summary_environments: ['production'],
              summary_types: ['inference'],
              summary_models: ['gpt-4o-mini'],
              summary_providers: ['openai'],
              summary_user_id: 'user_1',
              summary_conversation_id: 'conversation_1',
              ...spanProjectionRow(),
            },
          ],
        };
      },
    };
    const store = new DuckDBTraceStore({ executor, tableShape: 'append-only' });

    const overview = await store.getTraceOverview(TEST_PROJECT_ID, 'trace_1');

    expect(overview.summary).toMatchObject({ traceId: 'trace_1', spanCount: 1 });
    expect(queries).toHaveLength(1);
    const sql = queries.map((query) => query.sql).join('\n');
    expect(queries[0]?.sql).toContain('trace_id =');
    expect(sql).toContain('"deduped_trace_summaries" AS');
    expect(sql).toContain('"deduped_spans" AS');
    expect(sql).not.toContain('ts.event_date = s.event_date');
    expect(sql).not.toContain('count(*) AS span_count');

    await store.getTraceOverview(TEST_PROJECT_ID, 'trace_1', {
      spanCursor: `${Date.UTC(2026, 10, 26)}\tspan_1`,
    });
    expect(queries[1]?.sql).toContain('event_date >=');
    expect(queries[1]?.params).toContain('2026-11-26');
  });

  it.each(['unique-key', 'append-only'] as const)(
    'loads %s span details by the exact trace/span key without consulting summaries',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const controller = new AbortController();
      let receivedSignal: AbortSignal | undefined;
      const executor: TelemetryQueryExecutor = {
        async execute(query, options) {
          queries.push(query);
          receivedSignal = options?.signal;
          return {
            rows: [
              {
                project_id: TEST_PROJECT_ID,
                events_json: '[]',
                trace_id: 'trace_1',
                span_id: 'span_1',
                parent_span_id: null,
                name: 'root',
                kind: 'SERVER',
                start_ms: 10,
                end_ms: 20,
                status: 'OK',
                raw_span_json: null,
                user_id: 'user_1',
                conversation_id: 'conversation_1',
                input_cost_usd: null,
                output_cost_usd: null,
                reasoning_output_cost_usd: null,
                cache_creation_input_cost_usd: null,
                cache_read_input_cost_usd: null,
                total_cost_usd: null,
                cost_metadata_json: null,
                matched_model_name: null,
                pricing_source: null,
              },
            ],
          };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      const span = await store.getSpan(TEST_PROJECT_ID, 'trace_1', 'span_1', {
        signal: controller.signal,
      });

      expect(span).toMatchObject({ trace_id: 'trace_1', span_id: 'span_1' });
      expect(receivedSignal).toBe(controller.signal);
      expect(queries).toHaveLength(1);
      expect(queries[0]?.sql).toContain('s.raw_span_json');
      expect(queries[0]?.sql).toContain('s.cost_metadata_json');
      expect(queries[0]?.sql).toContain('span_id');
      expect(queries[0]?.sql).not.toContain('trace_summaries');
      expect(queries[0]?.params).toEqual(
        expect.arrayContaining([TEST_PROJECT_ID, 'trace_1', 'span_1']),
      );
      if (tableShape === 'append-only') {
        expect(queries[0]?.sql).toContain('"deduped_spans" AS');
      } else {
        expect(queries[0]?.sql).not.toContain('"deduped_spans" AS');
      }
    },
  );

  it('orders append-only span reads so a single-row read is deterministic', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor, tableShape: 'append-only' });

    // A bare LIMIT 1 over an unordered join picks an arbitrary row, so every
    // single-row span read has to carry its own total ordering.
    await store.getSpan(TEST_PROJECT_ID, 'trace_1', 'span_1');

    // Assert on the outer query only: the dedupe CTEs carry their own ORDER BY
    // inside row_number(), which would satisfy a whole-statement match even if
    // the row actually returned were arbitrary.
    const sql = queries[0]?.sql ?? '';
    const outerQuery = sql.slice(sql.lastIndexOf('FROM "deduped_spans"'));
    expect(outerQuery).toContain('LIMIT 1');
    expect(outerQuery).toMatch(/ORDER BY[\s\S]*start_ms[\s\S]*span_id[\s\S]*LIMIT 1/);
  });

  it('returns null when append-only trace summary is missing without scanning project-wide spans', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor, tableShape: 'append-only' });

    const overview = await store.getTraceOverview(TEST_PROJECT_ID, 'trace_missing');

    expect(overview).toBeNull();
    const sql = queries.map((query) => query.sql).join('\n');
    expect(sql).toContain('FROM "trace_summaries"');
    expect(sql).toContain('trace_id =');
    expect(sql).not.toContain('FROM "deduped_spans"');
  });

  it('binds listSpans ingestion cutoff separately from event-time bounds and cursor', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await store.listSpans(TEST_PROJECT_ID);
    const compiled = queries[0]!;
    // No ingestedAfterMs: ingestion cutoff defaults to 0; event bounds are absent.
    expect(normalizeSql(compiled.sql)).toMatch(/ingested_at\s*>=\s*\$\d+/);
    expect(compiled.params).toContain(0);
    expect(normalizeSql(compiled.sql)).not.toContain('start_ms >=');
    expect(normalizeSql(compiled.sql)).not.toContain('raw_span_json');

    queries.length = 0;
    await store.listSpans(TEST_PROJECT_ID, {
      ingestedAfterMs: 1234,
      startMs: 10,
      endMs: 99,
      cursor: { startMs: 5, spanId: 'span_cursor' },
      limit: 2,
    });
    const filtered = queries[0]!;
    const sql = normalizeSql(filtered.sql);
    expect(sql).toMatch(/ingested_at\s*>=\s*\$\d+/);
    expect(filtered.params).toContain(1234);
    expect(sql).toMatch(/start_ms\s*>=\s*\$\d+/);
    expect(sql).toMatch(/start_ms\s*<=\s*\$\d+/);
    expect(filtered.params).toEqual(expect.arrayContaining([10, 99, 5, 'span_cursor']));
    expect(sql).toMatch(
      /start_ms\s*>\s*\$\d+\s+OR\s*\(start_ms\s*=\s*\$\d+\s+AND\s+span_id\s*>\s*\$\d+\)/,
    );
    expect(sql).toMatch(/ORDER BY start_ms ASC, span_id ASC/);
  });

  it('selects hydrated payloads only on the includePayload branch', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [fullSpanRow()] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const result = await store.listSpans(TEST_PROJECT_ID, {
      includePayload: true,
      ingestedAfterMs: 1234,
      startMs: 10,
    });

    const sql = normalizeSql(queries[0]!.sql);
    expect(sql).toContain('s.raw_span_json');
    expect(sql).toMatch(/s\.ingested_at\s*>=\s*\$\d+/);
    expect(sql).toMatch(/s\.start_ms\s*>=\s*\$\d+/);
    expect(queries[0]!.params).toEqual(expect.arrayContaining([1234, 10]));
    expect(result.spans).toHaveLength(1);
  });

  it('pages listSpans one row past the budget and emits a cursor only when more rows remain', async () => {
    let page = 0;
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        const rows = Array.from({ length: page === 0 ? 3 : 2 }, (_, index) =>
          outlineSpanRow({ span_id: `s${index}`, start_ms: 10 + index * 10 }),
        );
        page += 1;
        return { rows };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const first = await store.listSpans(TEST_PROJECT_ID, { limit: 2 });
    expect(first.spans).toHaveLength(2);
    expect(first.pagination.nextCursor).toEqual({ startMs: 20, spanId: 's1' });

    const second = await store.listSpans(TEST_PROJECT_ID, {
      limit: 2,
      cursor: first.pagination.nextCursor!,
    });
    expect(second.spans).toHaveLength(2);
    expect(second.pagination.nextCursor).toBeNull();
  });

  it.each(['unique-key', 'append-only'] as const)(
    'counts spans per project from the %s source and treats a missing row as zero',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [{ n: '7' }] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      await expect(store.countSpans(TEST_PROJECT_ID)).resolves.toBe(7);
      expect(normalizeSql(queries[0]!.sql)).toContain('SELECT count(*) AS n');
      expect(queries[0]!.params).toContain(TEST_PROJECT_ID);
      if (tableShape === 'append-only') {
        expect(normalizeSql(queries[0]!.sql)).toContain('"deduped_spans" AS');
      }

      const empty = new DuckDBTraceStore({
        executor: {
          async execute() {
            return { rows: [] };
          },
        },
        tableShape,
      });
      await expect(empty.countSpans(TEST_PROJECT_ID)).resolves.toBe(0);
    },
  );

  it('clears spans and their summaries inside a single transaction', async () => {
    const queries: CompiledSqlQuery[] = [];
    let transactionCalls = 0;
    const txExecutor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('clear must execute inside a transaction');
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(txExecutor);
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await store.clear(TEST_PROJECT_ID);

    expect(transactionCalls).toBe(1);
    const sql = normalizeSql(queries.map((query) => query.sql).join(' '));
    expect(sql).toContain('DELETE FROM "spans" WHERE project_id = $');
    expect(sql).toContain('DELETE FROM "trace_summaries" WHERE project_id = $');
    expect(queries.every((query) => query.params.includes(TEST_PROJECT_ID))).toBe(true);
  });

  it('returns an empty non-truncated batch without querying when trace ids normalize away', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await expect(
      store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['', '   '], {
        budget: { maxSpans: 10 },
      }),
    ).resolves.toEqual({ spans: [], truncated: false });
    expect(queries).toHaveLength(0);
  });

  it('reports truncation immediately for a zero budget without querying', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await expect(
      store.listTraceSpansForTraceIds(TEST_PROJECT_ID, ['trace_1'], {
        budget: { maxSpans: 0 },
      }),
    ).resolves.toEqual({ spans: [], truncated: true });
    expect(queries).toHaveLength(0);
  });

  it('deduplicates and trims trace ids before compiling the batch IN filter', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    await store.listTraceSpansForTraceIds(
      TEST_PROJECT_ID,
      ['trace_a', ' trace_b ', 'trace_a', ''],
      { budget: { maxSpans: 10 } },
    );

    expect(queries[0]!.params.filter((value) => value === 'trace_a')).toHaveLength(1);
    expect(queries[0]!.params).toContain('trace_b');
    expect(normalizeSql(queries[0]!.sql)).toContain('trace_id IN');
  });

  it('trims one row past the batch budget and reports truncation from the returned rows', async () => {
    const trimmed: TelemetryQueryExecutor = {
      async execute() {
        return { rows: [fullSpanRow(), fullSpanRow(), fullSpanRow()] };
      },
    };
    const trimStore = new DuckDBTraceStore({ executor: trimmed });
    const truncated = await trimStore.listTraceSpansForTraceIds(
      TEST_PROJECT_ID,
      ['trace_1', 'trace_2'],
      { budget: { maxSpans: 2 } },
    );
    expect(truncated.spans).toHaveLength(2);
    expect(truncated.truncated).toBe(true);

    const complete: TelemetryQueryExecutor = {
      async execute() {
        return { rows: [fullSpanRow(), fullSpanRow()] };
      },
    };
    const completeStore = new DuckDBTraceStore({ executor: complete });
    const result = await completeStore.listTraceSpansForTraceIds(
      TEST_PROJECT_ID,
      ['trace_1', 'trace_2'],
      { budget: { maxSpans: 2 } },
    );
    expect(result.spans).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  it.each(['unique-key', 'append-only'] as const)(
    'lists a single trace spans ordered by event time from %s storage',
    async (tableShape) => {
      const queries: CompiledSqlQuery[] = [];
      const executor: TelemetryQueryExecutor = {
        async execute(query) {
          queries.push(query);
          return { rows: [fullSpanRow()] };
        },
      };
      const store = new DuckDBTraceStore({ executor, tableShape });

      const spans = await store.listTraceSpans(TEST_PROJECT_ID, 'trace_1');
      expect(spans).toHaveLength(1);
      if (tableShape === 'append-only') {
        const sql = normalizeSql(queries[0]!.sql);
        expect(sql).toContain('"deduped_spans" AS');
        expect(sql).toContain('trace_id IN');
        expect(sql).toContain('raw_span_json');
        expect(sql).toMatch(/ORDER BY s\.start_ms ASC, s\.span_id ASC/);
      } else {
        const spanQuery = queries.find((query) => query.sql.includes('FROM "spans"'))!;
        const sql = normalizeSql(spanQuery.sql);
        expect(sql).toMatch(/s\.trace_id\s*=\s*\$\d+/);
        expect(sql).toContain('raw_span_json');
        expect(sql).toMatch(/ORDER BY s\.start_ms ASC, s\.span_id ASC/);
      }
    },
  );

  it('reads every span of a trace without clipping to a stale summary event date', async () => {
    const queries: CompiledSqlQuery[] = [];
    const staleSummary = {
      trace_id: 'trace_1',
      event_date: '1970-01-01',
      root_span_id: 'transcript-root',
      root_span_name: 'TRAE session',
      started_at: 0,
      finished_at: 1798051704358,
      duration_ms: 1798051704358,
      span_count: 7,
      error_span_count: 1,
      total_cost_usd: null,
      environments: null,
      types: null,
      models: null,
      providers: null,
      user_id: null,
      conversation_id: 'trae:qa',
      input_preview: null,
      output_preview: null,
    };
    const rows = [
      fullSpanRow({ span_id: 'transcript-root', start_ms: 0 }),
      fullSpanRow({ span_id: 'guard-allow', start_ms: 1798051703694 }),
    ];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        if (query.sql.includes('FROM "trace_summaries"')) return { rows: [staleSummary] };
        return { rows };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const spans = await store.listTraceSpans(TEST_PROJECT_ID, 'trace_1');
    expect(spans.map((span) => span.span_id)).toEqual(['transcript-root', 'guard-allow']);
    const spanQuery = queries.find((query) => query.sql.includes('FROM "spans"'))!;
    expect(normalizeSql(spanQuery.sql)).not.toContain('event_date');

    queries.length = 0;
    const page = await store.listTraceSpansPage(TEST_PROJECT_ID, 'trace_1', { limit: 10 });
    expect(page.spans.map((span) => span.span_id)).toEqual(['transcript-root', 'guard-allow']);
    const pageQuery = queries.find((query) => query.sql.includes('FROM "spans"'))!;
    expect(normalizeSql(pageQuery.sql)).not.toContain('event_date');
  });

  it('does not constrain append-only trace span reads to summary dates', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [fullSpanRow()] };
      },
    };
    const store = new DuckDBTraceStore({ executor, tableShape: 'append-only' });

    await store.listTraceSpans(TEST_PROJECT_ID, 'trace_1');
    await store.listTraceSpansPage(TEST_PROJECT_ID, 'trace_1', { limit: 10 });

    for (const query of queries) {
      const sql = normalizeSql(query.sql);
      expect(sql).toContain('"deduped_spans" AS');
      expect(sql).not.toContain('"deduped_trace_summaries" AS');
      expect(sql).not.toContain('event_date');
    }
  });

  it('does not clip no-summary overview reads to the span cursor day', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        if (query.sql.includes('FROM "trace_summaries"')) return { rows: [] };
        if (query.sql.includes('count(*) AS span_count')) {
          return {
            rows: [
              {
                span_count: 2,
                error_span_count: 0,
                start_ms: 10,
                end_ms: 300,
                total_cost_usd: 0.1,
              },
            ],
          };
        }
        if (query.sql.includes('input_preview')) return { rows: [] };
        return {
          rows: [
            spanProjectionRow({ span_id: 'span_a', start_ms: 10 }),
            spanProjectionRow({ span_id: 'span_b', start_ms: 20 }),
          ],
        };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const overview = await store.getTraceOverview(TEST_PROJECT_ID, 'trace_1', {
      spanLimit: 1,
      spanCursor: `${Date.UTC(2026, 10, 26)}\tspan_a`,
    });
    expect(overview?.summary).toMatchObject({ spanCount: 2, startMs: 10 });
    const readQueries = queries.filter((query) => !query.sql.includes('FROM "trace_summaries"'));
    expect(readQueries.length).toBeGreaterThan(0);
    for (const query of readQueries) {
      expect(normalizeSql(query.sql)).not.toContain('event_date');
    }
  });

  it('pages a trace span list with a stable cursor and returns null when the page fills exactly', async () => {
    let page = 0;
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        if (query.sql.includes('FROM "trace_summaries"')) return { rows: [] };
        const rows = Array.from({ length: page === 0 ? 3 : 2 }, (_, index) =>
          fullSpanRow({ span_id: `p${index}`, start_ms: 10 + index * 10 }),
        );
        page += 1;
        return { rows };
      },
    };
    const store = new DuckDBTraceStore({ executor });

    const first = await store.listTraceSpansPage(TEST_PROJECT_ID, 'trace_1', { limit: 2 });
    expect(first.spans).toHaveLength(2);
    expect(first.pagination.nextCursor).toEqual({ startMs: 20, spanId: 'p1' });

    const second = await store.listTraceSpansPage(TEST_PROJECT_ID, 'trace_1', {
      limit: 2,
      cursor: first.pagination.nextCursor!,
    });
    expect(second.spans).toHaveLength(2);
    expect(second.pagination.nextCursor).toBeNull();
    const cursorSql = normalizeSql(queries[queries.length - 1]!.sql);
    expect(cursorSql).toMatch(
      /s\.start_ms\s*>\s*\$\d+\s+OR\s*\(s\.start_ms\s*=\s*\$\d+\s+AND\s+s\.span_id\s*>\s*\$\d+\)/,
    );
    expect(queries[queries.length - 1]!.params).toEqual(
      expect.arrayContaining([TEST_PROJECT_ID, 'trace_1', 20, 'p1']),
    );
  });
});

function normalizeSql(rawSql: string): string {
  return rawSql.replace(/\s+/g, ' ').trim();
}

function outlineSpanRow(overrides: Partial<SpanProjectionListRow> = {}): SpanProjectionListRow {
  return {
    trace_id: 'trace_1',
    span_id: 'span_1',
    parent_span_id: null,
    name: 'chat',
    kind: 'SERVER',
    start_ms: 10,
    end_ms: 20,
    status: 'OK',
    user_id: null,
    user_hash: null,
    conversation_id: null,
    scope_name: null,
    span_type: null,
    operation_name: null,
    provider_name: null,
    request_model: null,
    response_model: null,
    agent_id: null,
    agent_name: null,
    workflow_name: null,
    tool_name: null,
    tool_type: null,
    data_source_id: null,
    output_type: null,
    server_address: null,
    response_id: null,
    stream: null,
    error_type: null,
    input_tokens: null,
    output_tokens: null,
    reasoning_output_tokens: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    input_cost_usd: null,
    output_cost_usd: null,
    reasoning_output_cost_usd: null,
    cache_creation_input_cost_usd: null,
    cache_read_input_cost_usd: null,
    total_cost_usd: null,
    matched_model_name: null,
    events_json: '[]',
    pricing_source: null,
    ...overrides,
  };
}

function fullSpanRow(overrides: Partial<SpanRow> = {}): SpanRow {
  return {
    project_id: TEST_PROJECT_ID,
    trace_id: 'trace_1',
    span_id: 'span_1',
    parent_span_id: null,
    name: 'chat',
    kind: 'SERVER',
    start_ms: 10,
    end_ms: 20,
    status: 'OK',
    events_json: '[]',
    raw_span_json: null,
    user_id: null,
    conversation_id: null,
    input_cost_usd: null,
    output_cost_usd: null,
    reasoning_output_cost_usd: null,
    cache_creation_input_cost_usd: null,
    cache_read_input_cost_usd: null,
    total_cost_usd: null,
    cost_metadata_json: null,
    matched_model_name: null,
    pricing_source: null,
    ...overrides,
  };
}

function spanProjectionRow(
  overrides: Partial<TraceSpanProjectionRow> = {},
): TraceSpanProjectionRow {
  return {
    trace_id: 'trace_1',
    span_id: 'span_root',
    parent_span_id: null,
    name: 'root',
    kind: 'SERVER',
    start_ms: 10,
    end_ms: 20,
    status: 'OK',
    user_id: 'user_1',
    conversation_id: 'conversation_1',
    environment: 'production',
    span_type: 'inference',
    provider_name: 'openai',
    request_model: 'gpt-4o-mini',
    response_model: 'gpt-4o-mini',
    input_tokens: null,
    output_tokens: null,
    reasoning_output_tokens: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    input_cost_usd: null,
    output_cost_usd: null,
    reasoning_output_cost_usd: null,
    cache_creation_input_cost_usd: null,
    cache_read_input_cost_usd: null,
    total_cost_usd: null,
    ...overrides,
  };
}
