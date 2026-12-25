import { describe, expect, it, vi } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { buildConversationSpanForest, getConversationSpanForest } from './span-forest.js';
import { CONVERSATION_SPAN_FOREST_BUDGET } from './span-budget.js';
import { prepareTelemetrySpanForWrite } from '../telemetry-span-write.js';
import type {
  BudgetedSpanResult,
  BudgetedTraceReadOptions,
  TracePayloadReader,
} from '../trace/store.js';
import type {
  ListTraceOptions,
  TelemetrySummaryQueryService,
  TraceSummary,
} from '../trace-summary/query-service.js';

const TEST_PROJECT_ID = 'protest';

function summaryRow(patch: Partial<TraceSummary> = {}): TraceSummary {
  return {
    trace_id: 'trace-1',
    root_span_id: null,
    root_span_name: '',
    root_span_started_at: null,
    started_at: 0,
    finished_at: null,
    duration_ms: null,
    span_count: 0,
    error_span_count: 0,
    status: 'OK',
    user_id: null,
    user_hash: null,
    conversation_id: null,
    environments: [],
    types: [],
    models: [],
    providers: [],
    agents: [],
    workflows: [],
    guardrail_hits: {},
    input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: 0,
    total_cost_usd: 0,
    input_preview: null,
    output_preview: null,
    ...patch,
  };
}

function chatSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  parentSpanId?: string | null;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: options.parentSpanId ?? null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.input.messages': [{ role: 'user', content: 'q' }],
      'gen_ai.output.messages': [{ role: 'assistant', content: 'a' }],
    },
  }).enrichedSpan;
}

function plainSpan(options: { traceId: string; spanId: string; startMs: number }): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: {},
  }).enrichedSpan;
}

/** Queued canned rows per listTraces call; no filtering or pagination logic. */
function summaryQuery(queuedRows: readonly (readonly TraceSummary[])[] = []) {
  const listTraces = vi.fn(
    async (_projectId: string, _opts?: ListTraceOptions): Promise<TraceSummary[]> => [],
  );
  for (const rows of queuedRows) listTraces.mockResolvedValueOnce([...rows]);
  return {
    listTraces,
    getTraceStats: vi.fn(async () => ({
      start_ms: 0,
      end_ms: 0,
      bucket_ms: 0,
      buckets: [],
      issue_counts: { all: 0, errors: 0, guardrails: 0 },
    })),
    listConversations: vi.fn(async () => []),
    listUsers: vi.fn(async () => []),
  } satisfies TelemetrySummaryQueryService;
}

function spanReader(
  options: {
    spansByTraceId?: ReadonlyMap<string, readonly OTelSpan[]>;
    truncated?: boolean;
  } = {},
) {
  const spansByTraceId = new Map(options.spansByTraceId);
  const listTraceSpansForTraceIds = vi.fn(
    async (
      _projectId: string,
      traceIds: readonly string[],
      _opts: BudgetedTraceReadOptions,
    ): Promise<BudgetedSpanResult> => ({
      spans: traceIds.flatMap((traceId) => spansByTraceId.get(traceId) ?? []),
      truncated: options.truncated ?? false,
    }),
  );
  const listTraceSpansByKeys = vi.fn(async (): Promise<OTelSpan[]> => []);
  const getConversationSpan = vi.fn(async (): Promise<OTelSpan | null> => null);
  return {
    listTraceSpansForTraceIds,
    listTraceSpansByKeys,
    getConversationSpan,
  } satisfies TracePayloadReader;
}

describe('buildConversationSpanForest (pure projection)', () => {
  it('orders groups oldest-first and flattens spans chronologically within each trace', () => {
    const rows: TraceSummary[] = [
      summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' }),
      summaryRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' }),
    ];
    const spans = [
      chatSpan({ traceId: 't-1', spanId: 's-1-root', startMs: 10 }),
      chatSpan({ traceId: 't-1', spanId: 's-1-child', startMs: 11, parentSpanId: 's-1-root' }),
      chatSpan({ traceId: 't-2', spanId: 's-2-root', startMs: 20 }),
    ];

    const forest = buildConversationSpanForest(rows, spans);

    expect(forest.traceGroups).toEqual([
      {
        traceId: 't-1',
        rootSpanId: 's-1-root',
        rootSpanName: 's-1-root',
        startedAt: 10,
        turnNumber: 1,
      },
      {
        traceId: 't-2',
        rootSpanId: 's-2-root',
        rootSpanName: 's-2-root',
        startedAt: 20,
        turnNumber: 2,
      },
    ]);
    expect(forest.spanSummaries.map((summary) => summary.spanId)).toEqual([
      's-1-root',
      's-1-child',
      's-2-root',
    ]);
    expect(forest.totalSpanCount).toBe(3);
  });

  it('treats a span whose parent lives outside the trace as that trace root', () => {
    const rows = [summaryRow({ trace_id: 't-1', started_at: 10 })];
    const spans = [
      chatSpan({ traceId: 't-1', spanId: 's-1', startMs: 10, parentSpanId: 's-missing' }),
    ];

    const forest = buildConversationSpanForest(rows, spans);

    expect(forest.traceGroups[0]?.rootSpanId).toBe('s-1');
  });

  it('falls back to the summary row for a trace whose spans were not hydrated', () => {
    const rows = [
      summaryRow({
        trace_id: 't-empty',
        started_at: 10,
        root_span_id: 'row-root',
        root_span_name: 'row root name',
      }),
    ];

    const forest = buildConversationSpanForest(rows, []);

    expect(forest.traceGroups).toEqual([
      {
        traceId: 't-empty',
        rootSpanId: 'row-root',
        rootSpanName: 'row root name',
        startedAt: 10,
        turnNumber: 1,
      },
    ]);
    expect(forest.spanSummaries).toEqual([]);
    expect(forest.totalSpanCount).toBe(0);
  });

  it('ignores spans belonging to traces absent from the row window', () => {
    const rows = [summaryRow({ trace_id: 't-1', started_at: 10, span_count: 2 })];
    const orphan = plainSpan({ traceId: 't-other', spanId: 's-other', startMs: 30 });

    const forest = buildConversationSpanForest(rows, [orphan]);

    expect(forest.spanSummaries).toEqual([]);
    expect(forest.totalSpanCount).toBe(0);
  });
});

describe('getConversationSpanForest (query orchestration)', () => {
  it('enumerates the conversation newest-first, hydrates the chronological window, and asserts no extra rows leak', async () => {
    const summaryQueryService = summaryQuery([
      [
        summaryRow({ trace_id: 't-2', started_at: 20, span_count: 1, conversation_id: 'conv-1' }),
        summaryRow({ trace_id: 't-1', started_at: 10, span_count: 1, conversation_id: 'conv-1' }),
      ],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        ['t-1', [chatSpan({ traceId: 't-1', spanId: 's-1-root', startMs: 10 })]],
        ['t-2', [chatSpan({ traceId: 't-2', spanId: 's-2-root', startMs: 20 })]],
      ]),
    });

    const forest = await getConversationSpanForest(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledOnce();
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      limit: 51,
      filters: [
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['conv-1'],
        },
      ],
    });
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledOnce();
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-1', 't-2'],
      expect.objectContaining({
        payloadTier: 'outline',
        budget: CONVERSATION_SPAN_FOREST_BUDGET,
      }),
    );
    expect(forest.conversationId).toBe('conv-1');
    expect(forest.traceGroups.map((group) => group.traceId)).toEqual(['t-1', 't-2']);
    expect(forest.spanSummaries.map((summary) => summary.spanId)).toEqual(['s-1-root', 's-2-root']);
    expect(forest.totalSpanCount).toBe(2);
    expect(forest.expectedSpanCount).toBe(2);
    expect(forest.spansTruncated).toBe(false);
    expect(forest.hasMoreTraces).toBe(false);
  });

  it('keeps the newest traceLimit rows and reports truncation when more rows were available', async () => {
    const summaryQueryService = summaryQuery([
      [
        summaryRow({ trace_id: 't-3', started_at: 30, conversation_id: 'conv-1' }),
        summaryRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' }),
        summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' }),
      ],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map(
        ['t-1', 't-2', 't-3'].map((traceId) => [
          traceId,
          [
            chatSpan({
              traceId,
              spanId: `${traceId}-root`,
              startMs: Number(traceId.slice(-1)) * 10,
            }),
          ],
        ]),
      ),
    });

    const forest = await getConversationSpanForest(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      { traceLimit: 2 },
    );

    // One extra row over-fetched to detect hasMoreTraces; only the kept rows hydrate.
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({ limit: 3 }),
    );
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-2', 't-3'],
      expect.anything(),
    );
    // Truncation drops the oldest turn (t-1), not the most recent ones.
    expect(forest.traceGroups.map((group) => group.traceId)).toEqual(['t-2', 't-3']);
    expect(forest.hasMoreTraces).toBe(true);
  });

  it('returns an empty forest without calling the reader when no trace row matches', async () => {
    const summaryQueryService = summaryQuery([[]]);
    const tracePayloadReader = spanReader();

    const forest = await getConversationSpanForest(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-missing',
    );

    expect(tracePayloadReader.listTraceSpansForTraceIds).not.toHaveBeenCalled();
    expect(forest).toMatchObject({
      traceGroups: [],
      spanSummaries: [],
      totalSpanCount: 0,
      expectedSpanCount: 0,
      spansTruncated: false,
      hasMoreTraces: false,
    });
  });

  it('forwards the absolute time range and abort signal to both collaborators', async () => {
    const summaryQueryService = summaryQuery([
      [summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' })],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        ['t-1', [chatSpan({ traceId: 't-1', spanId: 's-1', startMs: 10 })]],
      ]),
    });
    const signal = new AbortController().signal;
    const range = { startMs: 1, endMs: 1_000 };
    const cursor = { startedAt: 10, traceId: 't-1' };

    await getConversationSpanForest(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      { range, cursor, signal },
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({ range, cursor }),
    );
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-1'],
      expect.objectContaining({ signal }),
    );
  });

  it('reports a span budget cut separately from the summary span count', async () => {
    const summaryQueryService = summaryQuery([
      [summaryRow({ trace_id: 't-1', started_at: 10, span_count: 3, conversation_id: 'conv-1' })],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        ['t-1', [chatSpan({ traceId: 't-1', spanId: 's-1', startMs: 10 })]],
      ]),
      truncated: true,
    });

    const forest = await getConversationSpanForest(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
    );

    expect(forest.totalSpanCount).toBe(1);
    expect(forest.expectedSpanCount).toBe(3);
    expect(forest.spansTruncated).toBe(true);
  });
});
