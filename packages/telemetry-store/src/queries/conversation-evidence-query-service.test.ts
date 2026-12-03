import { describe, expect, it } from 'vitest';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { basinSqlTelemetrySqlDialect, type TelemetrySqlDialect } from '../sql/dialect.js';

import { createDuckDBConversationEvidenceQueryService } from './conversation-evidence-query-service.js';

const TEST_PROJECT_ID = 'protest';

const WINDOW = { startMs: 1_700_000_000_000, endMs: 1_700_086_400_000 };

describe('DuckDBConversationEvidenceQueryService', () => {
  it('maps dirty trace ids to conversation refs', async () => {
    const { service, queries } = harness([
      {
        trace_id: 'trace-a',
        conversation_id: 'conv-a',
        started_at: 10,
        last_activity_at: 20,
      },
    ]);

    const refs = await service.conversationRefsForTraces(TEST_PROJECT_ID, ['trace-a']);

    expect(refs).toEqual([
      {
        traceId: 'trace-a',
        conversationId: 'conv-a',
        startedAt: 10,
        lastActivityAt: 20,
      },
    ]);
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('trace_id IN (');
    expect(compiled).toContain('GROUP BY trace_id');
    expect(compiled).not.toContain('WITH SELECT');
    expect(queries[0].params).toContain('trace-a');
  });

  it('reads conversation activity without requiring a time window', async () => {
    const { service, queries } = harness([
      {
        conversation_id: 'conv-a',
        first_activity_at: 10,
        last_activity_at: 20,
        trace_count: 2,
        sample_trace_ids: ['trace-a', 'trace-b'],
      },
    ]);

    const activity = await service.conversationActivity(TEST_PROJECT_ID, 'conv-a');

    expect(activity).toEqual({
      conversationId: 'conv-a',
      firstActivityAt: 10,
      lastActivityAt: 20,
      traceCount: 2,
      sampleTraceIds: ['trace-a', 'trace-b'],
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('conversation_id = ');
    expect(compiled).not.toContain('start_ms >=');
    expect(compiled).not.toContain('WITH SELECT');
    expect(queries[0].params).toContain('conv-a');
  });

  it('pushes the target conversation into append-only dedupe input', async () => {
    const { service, queries } = harness([], { tableShape: 'append-only' });

    await service.conversationActivity(TEST_PROJECT_ID, 'conv-a');

    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('conversation_id IN (');
    expect(compiled.indexOf('conversation_id IN (')).toBeLessThan(
      compiled.indexOf(') ranked_spans'),
    );
  });

  it('lists conversation activities inside a time window', async () => {
    const { service, queries } = harness([
      {
        conversation_id: 'conv-a',
        first_activity_at: 10,
        last_activity_at: 20,
        trace_count: 2,
        sample_trace_ids: ['trace-a', 'trace-b'],
      },
    ]);

    const page = await service.listConversationActivities(TEST_PROJECT_ID, WINDOW, {
      limit: 25,
    });

    expect(page).toEqual({
      items: [
        {
          conversationId: 'conv-a',
          firstActivityAt: 10,
          lastActivityAt: 20,
          traceCount: 2,
          sampleTraceIds: ['trace-a', 'trace-b'],
        },
      ],
      nextCursor: null,
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('WHERE project_id = $1');
    expect(compiled).toContain('GROUP BY conversation_id');
    expect(compiled).toContain('ORDER BY last_activity_at DESC, conversation_id ASC');
    expect(compiled).toContain('LIMIT $');
  });

  it('returns a cursor when a conversation activity page has more rows', async () => {
    const { service, queries } = harness([
      {
        conversation_id: 'conv-a',
        first_activity_at: 10,
        last_activity_at: 20,
        trace_count: 2,
        sample_trace_ids: ['trace-a'],
      },
      {
        conversation_id: 'conv-b',
        first_activity_at: 30,
        last_activity_at: 40,
        trace_count: 1,
        sample_trace_ids: ['trace-b'],
      },
    ]);

    const page = await service.listConversationActivities(TEST_PROJECT_ID, WINDOW, {
      limit: 1,
      cursor: { lastActivityAt: 100, conversationId: 'conv-start' },
    });

    expect(page).toEqual({
      items: [
        {
          conversationId: 'conv-a',
          firstActivityAt: 10,
          lastActivityAt: 20,
          traceCount: 2,
          sampleTraceIds: ['trace-a'],
        },
      ],
      nextCursor: { lastActivityAt: 20, conversationId: 'conv-a' },
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('last_activity_at <');
    expect(compiled).toContain('conversation_id >');
  });

  it('reads compact conversation trajectory evidence for conversation-scoped scans', async () => {
    const { service, queries } = harness([
      {
        conversation_id: 'conv-a',
        trace_id: 'trace-a',
        span_id: 'span-a',
        parent_span_id: null,
        step_index: 1,
        kind: 'reasoning',
        title: 'chat',
        status: 'OK',
        is_error: false,
        started_at: 10,
        finished_at: 20,
        latency_ms: 10,
        operation_name: 'chat',
        agent_id: null,
        agent_name: 'agent',
        workflow_name: null,
        model: 'gpt-test',
        tool_name: 'unknown',
        data_source_id: null,
        input_preview: 'Find the answer',
        output_preview: 'The answer is 42',
        input_tokens: 10,
        output_tokens: 5,
        cost_usd: 0.01,
        total_steps: 1,
      },
    ]);

    const evidence = await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    expect(evidence).toMatchObject([
      {
        version: 'conversation-trajectory-v2',
        conversationId: 'conv-a',
        traceIds: ['trace-a'],
        goal: { text: 'Find the answer' },
        terminal: {
          state: 'completed',
          finalAnswer: { text: 'The answer is 42' },
        },
        coverage: {
          sampledEventCount: 1,
          totalEventCount: 1,
          omittedEventCount: 0,
        },
      },
    ]);
    expect(evidence[0]?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'input_message',
          content: expect.objectContaining({ role: 'user', text: 'Find the answer' }),
          metadata: expect.objectContaining({ messageSource: 'preview' }),
        }),
        expect.objectContaining({
          id: 'span-a',
          kind: 'span',
          source: expect.objectContaining({ traceId: 'trace-a', spanId: 'span-a' }),
          content: expect.objectContaining({ text: 'The answer is 42' }),
          genAi: expect.objectContaining({
            operationName: 'chat',
            request: expect.objectContaining({ model: 'gpt-test' }),
            response: expect.objectContaining({ model: 'gpt-test' }),
            usage: expect.objectContaining({ inputTokens: 10, outputTokens: 5 }),
          }),
        }),
        expect.objectContaining({
          kind: 'output_message',
          content: expect.objectContaining({ role: 'assistant', text: 'The answer is 42' }),
        }),
      ]),
    );
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('conversation_id IN (');
    expect(compiled).toContain('ORDER BY conversation_id ASC, step_index ASC');
    expect(compiled).toContain(
      'row_number() OVER ( PARTITION BY s.conversation_id ORDER BY s.start_ms ASC',
    );
    expect(compiled).toContain('sampled AS');
    expect(compiled).toContain('anchors AS');
    expect(compiled).toContain('anchor_priority');
    expect(compiled).toContain('ordered.step_index BETWEEN a.step_index');
    expect(compiled).toContain('reverse_step_index');
    expect(compiled).toContain('diagnostic_sample_rank');
    expect(queries[0].params).toContain('conv-a');
  });

  it('does not treat tool output as the final assistant answer', async () => {
    const { service } = harness([
      {
        conversation_id: 'conv-a',
        trace_id: 'trace-a',
        span_id: 'span-a',
        parent_span_id: null,
        step_index: 1,
        kind: 'reasoning',
        title: 'chat',
        status: 'OK',
        is_error: false,
        started_at: 10,
        finished_at: 20,
        latency_ms: 10,
        operation_name: 'chat',
        agent_id: null,
        agent_name: 'agent',
        workflow_name: null,
        model: 'gpt-test',
        tool_name: null,
        input_preview: 'Find the record',
        output_preview: null,
        input_tokens: 10,
        output_tokens: 0,
        cost_usd: 0.01,
        total_steps: 2,
      },
      {
        conversation_id: 'conv-a',
        trace_id: 'trace-a',
        span_id: 'span-b',
        parent_span_id: 'span-a',
        step_index: 2,
        kind: 'tool_call',
        title: 'search',
        status: 'OK',
        is_error: false,
        started_at: 21,
        finished_at: 30,
        latency_ms: 9,
        operation_name: 'execute_tool',
        agent_id: null,
        agent_name: 'agent',
        workflow_name: null,
        model: null,
        tool_name: 'search',
        data_source_id: 'tickets',
        input_preview: '{"query":"record"}',
        output_preview: '0 results',
        input_tokens: 0,
        output_tokens: 0,
        cost_usd: 0,
        total_steps: 2,
      },
    ]);

    const evidence = await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    expect(evidence[0]).toMatchObject({
      goal: { text: 'Find the record' },
      terminal: { state: 'unknown', finalAnswer: null },
    });
    expect(evidence[0]?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'input_message',
          content: expect.objectContaining({ role: 'user', text: 'Find the record' }),
        }),
        expect.objectContaining({
          kind: 'span',
          genAi: expect.objectContaining({
            spanType: 'execute_tool',
            operationName: 'execute_tool',
            tool: expect.objectContaining({ name: 'search' }),
            retrieval: expect.objectContaining({ dataSourceId: 'tickets' }),
          }),
        }),
      ]),
    );
  });

  it('does not infer user goal from tool-only spans', async () => {
    const { service } = harness([
      {
        conversation_id: 'conv-a',
        trace_id: 'trace-a',
        span_id: 'span-a',
        parent_span_id: null,
        step_index: 1,
        kind: 'tool_call',
        title: 'search',
        status: 'OK',
        is_error: false,
        started_at: 10,
        finished_at: 20,
        latency_ms: 10,
        operation_name: 'execute_tool',
        agent_id: null,
        agent_name: 'agent',
        workflow_name: null,
        model: null,
        tool_name: 'search',
        data_source_id: 'tickets',
        input_preview: '{"query":"record"}',
        output_preview: '0 results',
        input_tokens: 0,
        output_tokens: 0,
        cost_usd: 0,
        total_steps: 1,
      },
    ]);

    const evidence = await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    expect(evidence[0]).toMatchObject({
      goal: null,
      terminal: { state: 'unknown', finalAnswer: null },
      events: [
        expect.objectContaining({
          kind: 'span',
          genAi: expect.objectContaining({
            spanType: 'execute_tool',
            operationName: 'execute_tool',
            tool: expect.objectContaining({ name: 'search' }),
          }),
        }),
      ],
    });
  });

  it('prefers role-scoped raw messages over projected previews when payload is retained', async () => {
    const { service } = harness([
      {
        conversation_id: 'conv-a',
        trace_id: 'trace-a',
        span_id: 'span-a',
        parent_span_id: null,
        step_index: 1,
        kind: 'reasoning',
        title: 'chat',
        status: 'OK',
        is_error: false,
        started_at: 10,
        finished_at: 20,
        latency_ms: 10,
        operation_name: 'chat',
        agent_id: null,
        agent_name: 'agent',
        workflow_name: null,
        model: 'gpt-test',
        tool_name: null,
        data_source_id: null,
        input_preview: 'system prompt\\nUser preview',
        output_preview: 'assistant preview',
        raw_span_json: JSON.stringify({
          attributes: {
            'gen_ai.input.messages': [
              { role: 'system', content: 'Follow policy.' },
              { role: 'user', content: 'Find the order status.' },
              { role: 'assistant', content: 'I will check the order.' },
              { role: 'user', content: 'Use the latest order event.' },
            ],
            'gen_ai.output.messages': [
              { role: 'assistant', content: 'The order is delayed.' },
              { role: 'assistant', content: 'Latest event says delayed by carrier.' },
            ],
          },
        }),
        input_tokens: 10,
        output_tokens: 5,
        cost_usd: 0.01,
        total_steps: 1,
      },
    ]);

    const evidence = await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    expect(evidence[0]).toMatchObject({
      goal: { text: 'Find the order status.\nUse the latest order event.' },
      terminal: {
        state: 'completed',
        finalAnswer: { text: 'The order is delayed.\nLatest event says delayed by carrier.' },
      },
    });
    expect(evidence[0]?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'input_message',
          content: expect.objectContaining({
            role: 'system',
            text: 'Follow policy.',
          }),
          metadata: expect.objectContaining({ messageSource: 'system_role_or_instructions' }),
        }),
        expect.objectContaining({
          kind: 'input_message',
          content: expect.objectContaining({
            role: 'user',
            text: 'Find the order status.\nUse the latest order event.',
          }),
          metadata: expect.objectContaining({ messageSource: 'message_role' }),
        }),
        expect.objectContaining({
          kind: 'output_message',
          content: expect.objectContaining({
            role: 'assistant',
            text: 'The order is delayed.\nLatest event says delayed by carrier.',
          }),
          metadata: expect.objectContaining({ messageSource: 'message_role' }),
        }),
      ]),
    );
  });

  it('compiles Basin SQL trajectory anchors with nullable regexp_match results', async () => {
    const { service, queries } = harness([], { sqlDialect: basinSqlTelemetrySqlDialect });
    await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled).not.toContain('regexp_matches(');
    expect(compiled).toMatch(/\(scope_name IS DISTINCT FROM \$\d+\)/);
    expect(compiled).toContain('anchor_neighborhoods AS');
    expect(compiled).toContain('nearest_anchor_distance');
    expect(compiled).not.toContain('SELECT min(anchor_priority)');
    expect(compiled.match(/regexp_match\(/g)).toHaveLength(2);
    expect(compiled).toMatch(/regexp_match\(coalesce\(output_preview, ''\), \$\d+\) IS NOT NULL/);
    expect(queries[0].params).toContain('[A-Z]{2,}-[0-9]+|https?://|[0-9]{2,}');
  });

  it('compiles DuckDB trajectory anchors with boolean regexp_matches results', async () => {
    const { service, queries } = harness([]);
    await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled.match(/regexp_matches\(/g)).toHaveLength(2);
    expect(compiled).not.toContain('regexp_match(');
  });

  it('does not read trajectory evidence without a conversation scope', async () => {
    const { service, queries } = harness([]);

    await expect(service.conversationTrajectoryEvidence(TEST_PROJECT_ID, WINDOW)).resolves.toEqual(
      [],
    );
    expect(queries).toHaveLength(0);
  });

  it('dedupes append-only spans before reading trajectory evidence', async () => {
    const { service, queries } = harness([], { tableShape: 'append-only' });

    await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('deduped_spans');
    expect(compiled).toContain('row_number() OVER');
    expect(compiled).toContain('conversation_id IN (');
    expect(compiled.indexOf('conversation_id IN (')).toBeLessThan(
      compiled.indexOf(') ranked_spans'),
    );
  });
});

describe('DuckDBConversationEvidenceQueryService summary-backed aggregates', () => {
  it('maps dirty trace ids from deduped trace summaries without scanning spans', async () => {
    const { service, queries } = harness(
      [
        {
          trace_id: 'trace-a',
          conversation_id: 'conv-a',
          started_at: 10,
          last_activity_at: 20,
        },
      ],
      { tableShape: 'append-only', traceSummariesTable: 'trace_summaries' },
    );

    const refs = await service.conversationRefsForTraces(TEST_PROJECT_ID, ['trace-a']);

    expect(refs).toEqual([
      { traceId: 'trace-a', conversationId: 'conv-a', startedAt: 10, lastActivityAt: 20 },
    ]);
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('deduped_trace_summaries');
    expect(compiled).toContain('FROM "deduped_trace_summaries"');
    expect(compiled).toContain('coalesce(finished_at, started_at)');
    expect(compiled).not.toContain('deduped_spans');
    expect(queries[0].params).toContain('trace-a');
  });

  it('pushes the target conversation into the summary dedupe scope', async () => {
    const { service, queries } = harness(
      [
        {
          conversation_id: 'conv-a',
          first_activity_at: 10,
          last_activity_at: 20,
          trace_count: 2,
          sample_trace_ids: ['trace-a', 'trace-b'],
        },
      ],
      { tableShape: 'append-only', traceSummariesTable: 'trace_summaries' },
    );

    const activity = await service.conversationActivity(TEST_PROJECT_ID, 'conv-a');

    expect(activity).toEqual({
      conversationId: 'conv-a',
      firstActivityAt: 10,
      lastActivityAt: 20,
      traceCount: 2,
      sampleTraceIds: ['trace-a', 'trace-b'],
    });
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('conversation_id IN (');
    expect(compiled.indexOf('conversation_id IN (')).toBeLessThan(
      compiled.indexOf(') ranked_trace_summaries'),
    );
    expect(compiled).not.toContain('ranked_spans');
  });

  it('pages activities over the summary started_at window', async () => {
    const { service, queries } = harness(
      [
        {
          conversation_id: 'conv-a',
          first_activity_at: 10,
          last_activity_at: 20,
          trace_count: 1,
          sample_trace_ids: ['trace-a'],
        },
      ],
      { tableShape: 'append-only', traceSummariesTable: 'trace_summaries' },
    );

    const page = await service.listConversationActivities(TEST_PROJECT_ID, WINDOW, {
      limit: 25,
    });

    expect(page.items).toHaveLength(1);
    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('activities AS (');
    expect(compiled).toContain('started_at >=');
    expect(compiled).toContain('GROUP BY conversation_id');
    expect(compiled).toContain('ORDER BY last_activity_at DESC, conversation_id ASC');
  });

  it('keeps trajectory detail reads on the spans table with summaries wired', async () => {
    const { service, queries } = harness([], {
      tableShape: 'append-only',
      traceSummariesTable: 'trace_summaries',
    });

    await service.conversationTrajectoryEvidence(TEST_PROJECT_ID, {
      ...WINDOW,
      conversationIds: ['conv-a'],
    });

    const compiled = normalize(queries[0].sql);
    expect(compiled).toContain('deduped_spans');
    expect(compiled).not.toContain('deduped_trace_summaries');
  });
});

function harness(
  rows: Record<string, unknown>[],
  opts: {
    tableShape?: 'unique-key' | 'append-only';
    sqlDialect?: TelemetrySqlDialect;
    traceSummariesTable?: string;
  } = {},
): {
  service: ReturnType<typeof createDuckDBConversationEvidenceQueryService>;
  queries: CompiledSqlQuery[];
} {
  const queries: CompiledSqlQuery[] = [];
  const executor: TelemetryQueryExecutor = {
    async execute<T = Record<string, unknown>>(query: CompiledSqlQuery) {
      queries.push(query);
      return { rows: rows as T[] };
    },
  };
  const service = createDuckDBConversationEvidenceQueryService({
    executor,
    ...(opts.tableShape ? { tableShape: opts.tableShape } : {}),
    ...(opts.sqlDialect ? { sqlDialect: opts.sqlDialect } : {}),
    ...(opts.traceSummariesTable ? { traceSummariesTable: opts.traceSummariesTable } : {}),
  });
  return { service, queries };
}

function normalize(rawSql: string): string {
  return rawSql.replace(/\s+/g, ' ').trim();
}
