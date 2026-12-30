import { describe, expect, it, vi } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  ConversationDetailNotFoundError,
  TraceSubjectAnchorNotFoundError,
  getConversationDetailSubject,
  getTaskRunDetailSubject,
  getTraceDetailSubject,
} from './detail-subject.js';
import { TRACE_DETAIL_SPAN_BUDGET } from './span-budget.js';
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

function partsMessage(role: string, content: string) {
  return { role, parts: [{ type: 'text', content }] };
}

function callSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  inputMessages: readonly unknown[];
  outputMessages: readonly unknown[];
  conversationId?: string | null;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: options.conversationId ?? null,
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.input.messages': [...options.inputMessages],
      'gen_ai.output.messages': [...options.outputMessages],
    },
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
    taskRunSpans?: readonly OTelSpan[];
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
  const listTraceSpansByKeys = vi.fn(
    async (
      _projectId: string,
      keys: readonly { traceId: string; spanId: string }[],
    ): Promise<OTelSpan[]> =>
      keys.flatMap((key) =>
        (spansByTraceId.get(key.traceId) ?? []).filter((span) => span.span_id === key.spanId),
      ),
  );
  const getConversationSpan = vi.fn(
    async (
      _projectId: string,
      conversationId: string,
      spanId: string,
    ): Promise<OTelSpan | null> => {
      for (const span of spansByTraceId.values()) {
        const match = span.find(
          (candidate) =>
            candidate.span_id === spanId && candidate.conversation_id === conversationId,
        );
        if (match) return match;
      }
      return null;
    },
  );
  const listTaskRunSpans = vi.fn(
    async (): Promise<BudgetedSpanResult> => ({
      spans: [...(options.taskRunSpans ?? [])],
      truncated: options.truncated ?? false,
    }),
  );
  return {
    listTraceSpansForTraceIds,
    listTaskRunSpans,
    listTraceSpansByKeys,
    getConversationSpan,
  } satisfies TracePayloadReader;
}

describe('getTraceDetailSubject (query orchestration)', () => {
  it('passes through the reader truncation flag without enforcing the span budget here', async () => {
    const anchorRow = summaryRow({
      trace_id: 't-big',
      started_at: 10,
      conversation_id: null,
    });
    const summaryQueryService = summaryQuery([[anchorRow]]);
    const manySpans = Array.from({ length: 5 }, (_, index) =>
      callSpan({
        traceId: 't-big',
        spanId: `call-${index}`,
        startMs: 10 + index,
        inputMessages: [partsMessage('user', `question ${index}`)],
        outputMessages: [partsMessage('assistant', `answer ${index}`)],
      }),
    );
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([['t-big', manySpans]]),
      truncated: true,
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-big',
    );

    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-big'],
      expect.objectContaining({
        payloadTier: 'outline',
        budget: TRACE_DETAIL_SPAN_BUDGET,
        priorityTraceId: 't-big',
      }),
    );
    // The orchestration only threads the reader's `truncated` flag through;
    // actual budget slicing belongs to the store/reader implementation.
    expect(subject.spansTruncated).toBe(true);
    expect(subject.spanSummaries.length).toBe(manySpans.length);
  });

  it('does not report truncation for a window inside the budget', async () => {
    const summaryQueryService = summaryQuery([
      [summaryRow({ trace_id: 't-small', started_at: 10, conversation_id: null })],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-small',
          [
            callSpan({
              traceId: 't-small',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'only question')],
              outputMessages: [partsMessage('assistant', 'only answer')],
            }),
          ],
        ],
      ]),
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-small',
    );

    expect(subject.spansTruncated).toBe(false);
  });

  it('normalizes a lone trace (no conversation id) to a single-shard stream and still builds turns', async () => {
    const anchorRow = summaryRow({
      trace_id: 't-1',
      started_at: 10,
      conversation_id: null,
    });
    const summaryQueryService = summaryQuery([[anchorRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-1',
          [
            callSpan({
              traceId: 't-1',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'first question')],
              outputMessages: [partsMessage('assistant', 'first answer')],
            }),
            callSpan({
              traceId: 't-1',
              spanId: 'call-2',
              startMs: 20,
              inputMessages: [
                partsMessage('user', 'first question'),
                partsMessage('assistant', 'first answer'),
                partsMessage('user', 'second question'),
              ],
              outputMessages: [partsMessage('assistant', 'second answer')],
            }),
          ],
        ],
      ]),
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-1',
    );

    // A lone trace resolves through the anchor lookup only; no conversation scope query runs.
    expect(summaryQueryService.listTraces).toHaveBeenCalledOnce();
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['t-1'],
    });
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-1'],
      expect.anything(),
    );
    // The stream id falls back to the anchor trace id; there is no explicit grouping.
    expect(subject.conversationId).toBe('t-1');
    expect(subject.hasExplicitConversation).toBe(false);
    expect(subject.anchor).toEqual({ traceId: 't-1', spanId: null });
    expect(subject.traceGroups.map((group) => group.traceId)).toEqual(['t-1']);
    expect(subject.spanSummaries.map((summary) => summary.spanId)).toEqual(['call-1', 'call-2']);
    expect(subject.totalSpanCount).toBe(2);
    // A single trace still carries a multi-round trajectory.
    expect(subject.turns).toHaveLength(2);
    expect(subject.hasMoreTraces).toBe(false);
  });

  it('derives the tree forest and the trajectory turns from the same multi-trace window', async () => {
    const DECOY_TRACE_ID = 't-other';
    const convFilter = {
      type: 'stringOptions' as const,
      column: 'conversationId',
      operator: 'any of' as const,
      value: ['conv-1'],
    };
    const anchorRow = summaryRow({
      trace_id: 't-2',
      started_at: 20,
      conversation_id: 'conv-1',
    });
    const olderRow = summaryRow({
      trace_id: 't-1',
      started_at: 10,
      conversation_id: 'conv-1',
    });
    const summaryQueryService = summaryQuery([
      // Detail anchor lookup (no conversation filter), then the single
      // anchor-window query scoped to the conversation.
      [anchorRow],
      [anchorRow, olderRow],
    ]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-1',
          [
            callSpan({
              traceId: 't-1',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'turn one')],
              outputMessages: [partsMessage('assistant', 'answer one')],
              conversationId: 'conv-1',
            }),
          ],
        ],
        [
          't-2',
          [
            callSpan({
              traceId: 't-2',
              spanId: 'call-2',
              startMs: 20,
              inputMessages: [partsMessage('user', 'turn two')],
              outputMessages: [partsMessage('assistant', 'answer two')],
              conversationId: 'conv-1',
            }),
          ],
        ],
      ]),
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-2',
      { anchorSpanId: 'call-2' },
    );

    // Detail anchor lookup (unfiltered), then one scoped anchor-window query.
    // The anchor row is reused instead of being fetched a second time.
    expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(2);
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['t-2'],
    });
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(
      2,
      TEST_PROJECT_ID,
      expect.objectContaining({
        anchorWindow: {
          startedAt: 20,
          traceId: 't-2',
          olderLimit: 51,
          newerLimit: 51,
        },
        filters: [convFilter],
        range: expect.objectContaining({
          startMs: 20 - 30 * 24 * 60 * 60 * 1000,
          endMs: 20 + 30 * 24 * 60 * 60 * 1000,
        }),
      }),
    );
    // Only the scoped conversation traces hydrate; a foreign-conversation trace
    // id never reaches the span reader, and none of its ids appear in the views.
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-1', 't-2'],
      expect.objectContaining({ priorityTraceId: 't-2' }),
    );
    expect(
      tracePayloadReader.listTraceSpansForTraceIds.mock.calls.every(
        (call) => !call[1].includes(DECOY_TRACE_ID),
      ),
    ).toBe(true);
    expect(subject.conversationId).toBe('conv-1');
    expect(subject.hasExplicitConversation).toBe(true);
    expect(subject.anchor).toEqual({ traceId: 't-2', spanId: 'call-2' });
    // Both projections cover exactly the conversation's traces, chronologically.
    expect(subject.traceGroups.map((group) => group.traceId)).toEqual(['t-1', 't-2']);
    expect(subject.traceGroups.map((group) => group.traceId)).not.toContain(DECOY_TRACE_ID);
    expect(subject.spanSummaries.map((summary) => summary.spanId)).toEqual(['call-1', 'call-2']);
    expect(subject.spanSummaries.map((summary) => summary.spanId)).not.toContain(DECOY_TRACE_ID);
    expect(subject.turns.map((turn) => turn.steps[0]?.model_call.span_id)).toEqual([
      'call-1',
      'call-2',
    ]);
    // The subject carries full payloads for the visible spans, anchor trace
    // first, so the client can reuse them before calling getSpan.
    expect(subject.spanDetails.map((span) => span.span_id)).toEqual(['call-2', 'call-1']);
    expect(subject.trace.traceId).toBe('t-2');
  });

  it('resolves the anchor and conversation window in one query when the list row supplies hints', async () => {
    const anchorRow = summaryRow({
      trace_id: 't-hinted',
      started_at: 20,
      conversation_id: 'conv-hinted',
    });
    const olderRow = summaryRow({
      trace_id: 't-older',
      started_at: 10,
      conversation_id: 'conv-hinted',
    });
    const summaryQueryService = summaryQuery([[anchorRow, olderRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-older',
          [
            callSpan({
              traceId: 't-older',
              spanId: 'old-call',
              startMs: 10,
              inputMessages: [partsMessage('user', 'older')],
              outputMessages: [partsMessage('assistant', 'older answer')],
              conversationId: 'conv-hinted',
            }),
          ],
        ],
        [
          't-hinted',
          [
            callSpan({
              traceId: 't-hinted',
              spanId: 'hinted-call',
              startMs: 20,
              inputMessages: [partsMessage('user', 'newer')],
              outputMessages: [partsMessage('assistant', 'newer answer')],
              conversationId: 'conv-hinted',
            }),
          ],
        ],
      ]),
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-hinted',
      { anchorStartedAt: 20, anchorConversationId: 'conv-hinted' },
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledOnce();
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        anchorWindow: {
          startedAt: 20,
          traceId: 't-hinted',
          olderLimit: 51,
          newerLimit: 51,
        },
      }),
    );
    expect(subject.conversationId).toBe('conv-hinted');
    expect(subject.trace.traceId).toBe('t-hinted');
    expect(subject.traceGroups.map((group) => group.traceId)).toEqual(['t-older', 't-hinted']);
  });

  it('uses the anchor start-time hint to bound the lookup and falls back when the hint misses', async () => {
    const anchorRow = summaryRow({
      trace_id: 't-hint',
      started_at: 1_700_000_000_000,
      conversation_id: null,
    });
    const summaryQueryService = summaryQuery([[], [anchorRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-hint',
          [
            callSpan({
              traceId: 't-hint',
              spanId: 'call-hint',
              startMs: 1_700_000_000_000,
              inputMessages: [partsMessage('user', 'hinted question')],
              outputMessages: [partsMessage('assistant', 'hinted answer')],
            }),
          ],
        ],
      ]),
    });

    const subject = await getTraceDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      't-hint',
      { anchorStartedAt: 1_700_000_000_000 },
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(2);
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(
      1,
      TEST_PROJECT_ID,
      expect.objectContaining({
        limit: 1,
        traceIds: ['t-hint'],
        range: expect.objectContaining({
          startMs: 1_700_000_000_000 - 24 * 60 * 60 * 1000,
          endMs: 1_700_000_000_000 + 24 * 60 * 60 * 1000,
        }),
      }),
    );
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(2, TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['t-hint'],
    });
    expect(subject.trace.traceId).toBe('t-hint');
  });

  it('throws when the anchor trace does not exist', async () => {
    const summaryQueryService = summaryQuery([[]]);
    const tracePayloadReader = spanReader();

    await expect(
      getTraceDetailSubject(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'missing',
      ),
    ).rejects.toBeInstanceOf(TraceSubjectAnchorNotFoundError);
    expect(tracePayloadReader.listTraceSpansForTraceIds).not.toHaveBeenCalled();
  });
});

describe('getConversationDetailSubject (query orchestration)', () => {
  const convFilter = {
    type: 'stringOptions' as const,
    column: 'conversationId',
    operator: 'any of' as const,
    value: ['conv-1'],
  };

  it('anchors the conversation window on its newest trace by default', async () => {
    const olderRow = summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' });
    const newestRow = summaryRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' });
    const summaryQueryService = summaryQuery([[newestRow], [olderRow, newestRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-1',
          [
            callSpan({
              traceId: 't-1',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'turn one')],
              outputMessages: [partsMessage('assistant', 'answer one')],
              conversationId: 'conv-1',
            }),
          ],
        ],
        [
          't-2',
          [
            callSpan({
              traceId: 't-2',
              spanId: 'call-2',
              startMs: 20,
              inputMessages: [partsMessage('user', 'turn two')],
              outputMessages: [partsMessage('assistant', 'answer two')],
              conversationId: 'conv-1',
            }),
          ],
        ],
      ]),
    });

    const subject = await getConversationDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
    );

    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
      limit: 1,
      filters: [convFilter],
    });
    expect(subject.conversationId).toBe('conv-1');
    expect(subject.hasExplicitConversation).toBe(true);
    expect(subject.anchor).toEqual({ traceId: 't-2', spanId: null });
    expect(subject.trace.traceId).toBe('t-2');
    expect(subject.turns).toHaveLength(2);
  });

  it('anchors on the trace that owns the selected span', async () => {
    const olderRow = summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' });
    const newestRow = summaryRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' });
    const summaryQueryService = summaryQuery([[olderRow], [olderRow, newestRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-1',
          [
            callSpan({
              traceId: 't-1',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'turn one')],
              outputMessages: [partsMessage('assistant', 'answer one')],
              conversationId: 'conv-1',
            }),
          ],
        ],
        [
          't-2',
          [
            callSpan({
              traceId: 't-2',
              spanId: 'call-2',
              startMs: 20,
              inputMessages: [partsMessage('user', 'turn two')],
              outputMessages: [partsMessage('assistant', 'answer two')],
              conversationId: 'conv-1',
            }),
          ],
        ],
      ]),
    });

    const subject = await getConversationDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      { anchorSpanId: 'call-1' },
    );

    expect(tracePayloadReader.getConversationSpan).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      'conv-1',
      'call-1',
      expect.objectContaining({ signal: undefined }),
    );
    expect(subject.anchor).toEqual({ traceId: 't-1', spanId: 'call-1' });
    expect(subject.trace.traceId).toBe('t-1');
  });

  it('uses an explicit trace hint when it belongs to the conversation', async () => {
    const olderRow = summaryRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' });
    const newestRow = summaryRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' });
    const summaryQueryService = summaryQuery([[olderRow], [olderRow, newestRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          't-1',
          [
            callSpan({
              traceId: 't-1',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'turn one')],
              outputMessages: [partsMessage('assistant', 'answer one')],
              conversationId: 'conv-1',
            }),
          ],
        ],
      ]),
    });

    const subject = await getConversationDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      { anchorTraceId: 't-1' },
    );

    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['t-1'],
      filters: [convFilter],
    });
    expect(subject.anchor.traceId).toBe('t-1');
  });

  it('accepts a lone trace id as its own single-trace session', async () => {
    const loneRow = summaryRow({ trace_id: 'lone', started_at: 10, conversation_id: null });
    const summaryQueryService = summaryQuery([[], [loneRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          'lone',
          [
            callSpan({
              traceId: 'lone',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'only question')],
              outputMessages: [partsMessage('assistant', 'only answer')],
            }),
          ],
        ],
      ]),
    });

    const subject = await getConversationDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'lone',
    );

    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
      limit: 1,
      filters: [
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['lone'],
        },
      ],
    });
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(2, TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['lone'],
    });
    expect(subject.conversationId).toBe('lone');
    expect(subject.hasExplicitConversation).toBe(false);
    expect(subject.anchor).toEqual({ traceId: 'lone', spanId: null });
    expect(subject.turns).toHaveLength(1);
  });

  it('resolves a trace id that belongs to an explicit conversation to that conversation', async () => {
    const traceRow = summaryRow({
      trace_id: 'trace-in-conv',
      started_at: 10,
      conversation_id: 'conv-9',
    });
    const summaryQueryService = summaryQuery([[], [traceRow], [traceRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          'trace-in-conv',
          [
            callSpan({
              traceId: 'trace-in-conv',
              spanId: 'call-1',
              startMs: 10,
              inputMessages: [partsMessage('user', 'question')],
              outputMessages: [partsMessage('assistant', 'answer')],
              conversationId: 'conv-9',
            }),
          ],
        ],
      ]),
    });

    const subject = await getConversationDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'trace-in-conv',
    );

    expect(subject.conversationId).toBe('conv-9');
    expect(subject.hasExplicitConversation).toBe(true);
    expect(subject.anchor.traceId).toBe('trace-in-conv');
  });

  it('throws when neither the conversation nor its trace exists', async () => {
    const summaryQueryService = summaryQuery([[], []]);
    const tracePayloadReader = spanReader();

    await expect(
      getConversationDetailSubject(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'missing',
      ),
    ).rejects.toBeInstanceOf(ConversationDetailNotFoundError);
    expect(tracePayloadReader.listTraceSpansForTraceIds).not.toHaveBeenCalled();
  });
});

describe('getTaskRunDetailSubject', () => {
  it('projects turns and the span forest from only this run spans inside a shared session trace', async () => {
    const runOne = callSpan({
      traceId: 'trace-shared',
      spanId: 'call-run-1',
      startMs: 1_000,
      inputMessages: [partsMessage('user', 'first prompt')],
      outputMessages: [partsMessage('assistant', 'first answer')],
      conversationId: 'claude-code:sess-1',
    });
    const runTwoCall = callSpan({
      traceId: 'trace-shared',
      spanId: 'call-run-2',
      startMs: 5_000,
      inputMessages: [partsMessage('user', 'follow-up prompt')],
      outputMessages: [partsMessage('assistant', 'follow-up answer')],
      conversationId: 'claude-code:sess-1',
    });
    const taggedRunTwoCall: OTelSpan = {
      ...runTwoCall,
      attributes: {
        ...runTwoCall.attributes,
        'provon.task.id': 'task-1',
        'provon.task.run.id': 'run-2',
      },
    };
    const sharedSessionRoot = prepareTelemetrySpanForWrite({
      trace_id: 'trace-shared',
      span_id: 'session-root',
      parent_span_id: null,
      name: 'Claude Code session',
      start_ms: 900,
      end_ms: 5_200,
      conversation_id: 'claude-code:sess-1',
      attributes: { 'gen_ai.operation.name': 'invoke_agent' },
    }).enrichedSpan;
    const row = summaryRow({
      trace_id: 'trace-shared',
      root_span_id: 'session-root',
      root_span_name: 'Claude Code session',
      started_at: 1_000,
      finished_at: 5_100,
      duration_ms: 4_100,
      conversation_id: 'claude-code:sess-1',
    });
    const summaryQueryService = summaryQuery([[row]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([['trace-shared', [sharedSessionRoot, runOne, taggedRunTwoCall]]]),
      taskRunSpans: [taggedRunTwoCall],
    });

    const subject = await getTaskRunDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'run-2',
    );

    expect(subject).not.toBeNull();
    expect(subject!.conversationId).toBe('claude-code:sess-1');
    expect(subject!.hasExplicitConversation).toBe(true);
    expect(subject!.taskIds).toEqual(['task-1']);
    const turnSpanIds = subject!.turns.flatMap((turn) =>
      turn.steps.map((step) => step.model_call.span_id),
    );
    expect(turnSpanIds).toEqual(['call-run-2']);
    expect(subject!.spanSummaries.map((span) => span.spanId).sort()).toEqual([
      'call-run-2',
      'session-root',
    ]);
    expect(subject!.traceGroups[0]?.rootSpanId).toBe('session-root');
    expect(tracePayloadReader.listTraceSpansByKeys).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      [{ traceId: 'trace-shared', spanId: 'session-root' }],
      {},
    );
    expect(subject!.trajectoryPagination.prevCursor).toBeNull();
    expect(subject!.trajectoryPagination.nextCursor).toBeNull();
  });

  it('returns null when no telemetry spans have been ingested for the run yet', async () => {
    const summaryQueryService = summaryQuery([[]]);
    const tracePayloadReader = spanReader({ taskRunSpans: [] });

    const subject = await getTaskRunDetailSubject(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'run-missing',
    );

    expect(subject).toBeNull();
    expect(summaryQueryService.listTraces).not.toHaveBeenCalled();
  });
});
