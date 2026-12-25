import { describe, expect, it, vi, type Mock } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { OTelSpanSchema, type OTelSpan } from '@provon/telemetry-schema';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import type {
  TelemetrySummaryQueryService,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import { createTraceRoutes } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';
const PROJECT_PATH = `/v1/projects/${TEST_PROJECT_ID}`;

type SummaryService = TelemetrySummaryQueryService & GuardrailQueryService;

function summaryStub() {
  const listTraces: Mock<SummaryService['listTraces']> = vi.fn(async () => []);
  const getTraceStats: Mock<SummaryService['getTraceStats']> = vi.fn(async () => ({
    start_ms: 0,
    end_ms: 0,
    bucket_ms: 0,
    buckets: [],
    issue_counts: { all: 0, errors: 0, guardrails: 0 },
  }));
  const listConversations: Mock<SummaryService['listConversations']> = vi.fn(async () => []);
  const listUsers: Mock<SummaryService['listUsers']> = vi.fn(async () => []);
  const getGuardrailStats: Mock<SummaryService['getGuardrailStats']> = vi.fn(async () => ({
    range: { startMs: 0, endMs: 0 },
    rules: [],
  }));
  return { listTraces, getTraceStats, listConversations, listUsers, getGuardrailStats };
}

function traceStoreStub() {
  const appendSpans: Mock<TraceStore['appendSpans']> = vi.fn(async () => {});
  const listTraceSpansForTraceIds: Mock<TraceStore['listTraceSpansForTraceIds']> = vi.fn(
    async () => ({ spans: [], truncated: false }),
  );
  const listTraceSpansByKeys: Mock<TraceStore['listTraceSpansByKeys']> = vi.fn(async () => []);
  const listTraceSpans: Mock<TraceStore['listTraceSpans']> = vi.fn(async () => []);
  const listTraceSpansPage: Mock<TraceStore['listTraceSpansPage']> = vi.fn(async () => ({
    spans: [],
    pagination: { limit: 100, nextCursor: null },
  }));
  const getTraceOverview: Mock<TraceStore['getTraceOverview']> = vi.fn(async () => null);
  const getSpan: Mock<TraceStore['getSpan']> = vi.fn(async () => null);
  const getConversationSpan: Mock<TraceStore['getConversationSpan']> = vi.fn(async () => null);
  const listSpans: Mock<TraceStore['listSpans']> = vi.fn(async () => ({
    spans: [],
    pagination: { limit: 100, nextCursor: null },
  }));
  const countSpans: Mock<TraceStore['countSpans']> = vi.fn(async () => 0);
  const clear: Mock<TraceStore['clear']> = vi.fn(async () => {});
  return {
    appendSpans,
    listTraceSpansForTraceIds,
    listTraceSpansByKeys,
    listTraceSpans,
    listTraceSpansPage,
    getTraceOverview,
    getSpan,
    getConversationSpan,
    listSpans,
    countSpans,
    clear,
  };
}

function traceRow(partial: Partial<TraceSummary> = {}): TraceSummary {
  return {
    input_preview: null,
    output_preview: null,
    trace_id: 'trace-fixture',
    root_span_id: null,
    root_span_name: 'root',
    root_span_started_at: null,
    started_at: 0,
    finished_at: null,
    duration_ms: null,
    span_count: 1,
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
    first_ingested_at: 0,
    last_ingested_at: 0,
    updated_at: 0,
    ...partial,
  };
}

function traceSpan(overrides: Record<string, unknown>): OTelSpan {
  return prepareTelemetrySpanForWrite(
    OTelSpanSchema.parse({
      trace_id: 'trace-fixture',
      span_id: 'span-fixture',
      name: 'span-fixture',
      start_ms: 0,
      end_ms: 1,
      ...overrides,
    }),
  ).enrichedSpan;
}

function appFor(
  summary: SummaryService,
  store: TraceStore,
  options: { traceDetailSubjectCacheTtlMs?: number } = {},
) {
  return createTraceRoutes({
    traceStore: store,
    summaryQueryService: summary,
    authResolver: new SingleTenantAuthResolver({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
    }),
    ...options,
  });
}

describe('trace detail subject route', () => {
  it('returns one fused subject with the whole conversation forest in a single response', async () => {
    const rowsById = new Map<string, TraceSummary>([
      [
        't-1',
        traceRow({
          trace_id: 't-1',
          started_at: 10,
          conversation_id: 'conv-1',
          root_span_name: 's-1',
        }),
      ],
      [
        't-2',
        traceRow({
          trace_id: 't-2',
          started_at: 20,
          conversation_id: 'conv-1',
          root_span_name: 's-2',
        }),
      ],
    ]);
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      if (options.traceIds?.length) {
        return options.traceIds.flatMap((id) => {
          const row = rowsById.get(id);
          return row ? [row] : [];
        });
      }
      if (options.cursor) return [rowsById.get('t-1')!];
      return [...rowsById.values()].sort((a, b) => b.started_at - a.started_at);
    });
    const store = traceStoreStub();
    const spansByTrace = new Map<string, OTelSpan[]>([
      [
        't-1',
        [
          traceSpan({
            trace_id: 't-1',
            span_id: 's-1',
            name: 's-1',
            start_ms: 10,
            end_ms: 11,
            conversation_id: 'conv-1',
          }),
        ],
      ],
      [
        't-2',
        [
          traceSpan({
            trace_id: 't-2',
            span_id: 's-2',
            name: 's-2',
            start_ms: 20,
            end_ms: 21,
            conversation_id: 'conv-1',
          }),
        ],
      ],
    ]);
    store.listTraceSpansForTraceIds.mockImplementation(async (_projectId, traceIds) => ({
      spans: traceIds.flatMap((id) => spansByTrace.get(id) ?? []),
      truncated: false,
    }));
    const app = appFor(summary, store);

    const res = await app.request(`${PROJECT_PATH}/traces/t-2/detail`);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      conversationId: 'conv-1',
      hasExplicitConversation: true,
      anchor: { traceId: 't-2', spanId: null },
    });
    // The anchor lookup addresses exactly the requested trace.
    expect(summary.listTraces.mock.calls[0]![1]).toMatchObject({
      limit: 1,
      traceIds: ['t-2'],
    });
    // The window spans are hydrated through the bounded payload reader once.
    expect(store.listTraceSpansForTraceIds).toHaveBeenCalledTimes(1);
    expect(store.listTraceSpansForTraceIds.mock.calls[0]![2]).toMatchObject({
      payloadTier: 'outline',
    });
    // The forest is whole-conversation from the start — no post-mount swap.
    expect(body.traceGroups.map((group: { traceId: string }) => group.traceId)).toEqual([
      't-1',
      't-2',
    ]);
    expect(body.spanSummaries.map((item: { spanId: string }) => item.spanId)).toEqual([
      's-1',
      's-2',
    ]);
    expect(Array.isArray(body.turns)).toBe(true);
  });

  it('normalizes a trace without a conversation to a single-shard stream', async () => {
    const lone = traceRow({ trace_id: 'lone', started_at: 10 });
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      if (options.traceIds?.length) return [lone];
      if (options.cursor) return [];
      return [lone];
    });
    const store = traceStoreStub();
    store.listTraceSpansForTraceIds.mockImplementation(async () => ({
      spans: [traceSpan({ trace_id: 'lone', span_id: 's', name: 's', start_ms: 10, end_ms: 11 })],
      truncated: false,
    }));
    const app = appFor(summary, store);

    const res = await app.request(`${PROJECT_PATH}/traces/lone/detail`);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      conversationId: 'lone',
      hasExplicitConversation: false,
      traceGroups: [{ traceId: 'lone' }],
    });
  });

  it('encodes trajectory pagination cursors as opaque wire strings', async () => {
    const rowsById = new Map<string, TraceSummary>([
      ['t-1', traceRow({ trace_id: 't-1', started_at: 10, conversation_id: 'conv-1' })],
      ['t-2', traceRow({ trace_id: 't-2', started_at: 20, conversation_id: 'conv-1' })],
    ]);
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      if (options.traceIds?.length) {
        return options.traceIds.flatMap((id) => {
          const row = rowsById.get(id);
          return row ? [row] : [];
        });
      }
      if (options.cursor) return [rowsById.get('t-1')!];
      return [...rowsById.values()].sort((a, b) => b.started_at - a.started_at);
    });
    const store = traceStoreStub();
    const spansByTrace = new Map<string, OTelSpan[]>([
      [
        't-1',
        [
          traceSpan({
            trace_id: 't-1',
            span_id: 'llm-1',
            name: 'llm-1',
            start_ms: 10,
            end_ms: 11,
            conversation_id: 'conv-1',
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [{ role: 'user', content: 'first' }],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'first answer' }],
            },
          }),
        ],
      ],
      [
        't-2',
        [
          traceSpan({
            trace_id: 't-2',
            span_id: 'llm-2',
            name: 'llm-2',
            start_ms: 20,
            end_ms: 21,
            conversation_id: 'conv-1',
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [{ role: 'user', content: 'second' }],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'second answer' }],
            },
          }),
        ],
      ],
    ]);
    store.listTraceSpansForTraceIds.mockImplementation(async (_projectId, traceIds) => ({
      spans: traceIds.flatMap((id) => spansByTrace.get(id) ?? []),
      truncated: false,
    }));
    const app = appFor(summary, store);

    const res = await app.request(`${PROJECT_PATH}/traces/t-2/detail?trajectoryLimit=1`);

    expect(res.status).toBe(200);
    const body = await res.json();
    const { prevCursor, nextCursor, limit } = body.trajectoryPagination;
    expect(limit).toBe(1);
    // The domain cursor is an object; the wire must carry encoded strings so the
    // client can hand them straight back to the paginated trajectory endpoint.
    for (const cursor of [prevCursor, nextCursor]) {
      expect(cursor === null || typeof cursor === 'string').toBe(true);
    }
    expect(prevCursor === null && nextCursor === null).toBe(false);
  });

  it('returns 404 when the anchor trace is missing', async () => {
    const summary = summaryStub();
    summary.listTraces.mockResolvedValue([]);
    const store = traceStoreStub();
    const app = appFor(summary, store);

    const res = await app.request(`${PROJECT_PATH}/traces/missing/detail`);

    expect(res.status).toBe(404);
    // A missing anchor must fail before any span hydration happens.
    expect(store.listTraceSpansForTraceIds).not.toHaveBeenCalled();
  });

  it('reuses the fused subject for repeat opens within the cache TTL', async () => {
    const lone = traceRow({ trace_id: 'cached', started_at: 10 });
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      if (opts?.traceIds?.length) return [lone];
      return [lone];
    });
    const store = traceStoreStub();
    store.listTraceSpansForTraceIds.mockImplementation(async () => ({
      spans: [traceSpan({ trace_id: 'cached', span_id: 's', name: 's', start_ms: 10, end_ms: 11 })],
      truncated: false,
    }));
    const app = appFor(summary, store, { traceDetailSubjectCacheTtlMs: 15_000 });

    const first = await app.request(`${PROJECT_PATH}/traces/cached/detail`);
    const second = await app.request(`${PROJECT_PATH}/traces/cached/detail`);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // Anchor lookup + span hydration once; the second open is a cache hit.
    expect(summary.listTraces).toHaveBeenCalledTimes(1);
    expect(store.listTraceSpansForTraceIds).toHaveBeenCalledTimes(1);
  });

  it('honours an explicit anchor start-time hint', async () => {
    const lone = traceRow({ trace_id: 'hinted', started_at: 10 });
    const summary = summaryStub();
    summary.listTraces.mockResolvedValue([lone]);
    const store = traceStoreStub();
    const app = appFor(summary, store, { traceDetailSubjectCacheTtlMs: 0 });

    const res = await app.request(`${PROJECT_PATH}/traces/hinted/detail?anchorStartedAt=10`);

    expect(res.status).toBe(200);
    expect(summary.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        traceIds: ['hinted'],
        range: { startMs: 10 - 86_400_000, endMs: 10 + 86_400_000 },
      }),
    );
  });
});

describe('conversation detail subject route', () => {
  function conversationFixture() {
    const rows = [
      traceRow({
        trace_id: 't-1',
        started_at: 10,
        conversation_id: 'conv-1',
        root_span_name: 's-1',
      }),
      traceRow({
        trace_id: 't-2',
        started_at: 20,
        conversation_id: 'conv-1',
        root_span_name: 's-2',
      }),
    ];
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      if (options.traceIds?.length) {
        return options.traceIds.flatMap((id) => rows.filter((row) => row.trace_id === id));
      }
      return [...rows].sort((a, b) => b.started_at - a.started_at);
    });
    const store = traceStoreStub();
    const spans = new Map<string, OTelSpan[]>([
      [
        't-1',
        [
          traceSpan({
            trace_id: 't-1',
            span_id: 's-1',
            name: 's-1',
            start_ms: 10,
            end_ms: 11,
            conversation_id: 'conv-1',
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [{ role: 'user', content: 'first' }],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'first answer' }],
            },
          }),
        ],
      ],
      [
        't-2',
        [
          traceSpan({
            trace_id: 't-2',
            span_id: 's-2',
            name: 's-2',
            start_ms: 20,
            end_ms: 21,
            conversation_id: 'conv-1',
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [{ role: 'user', content: 'second' }],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'second answer' }],
            },
          }),
        ],
      ],
    ]);
    store.listTraceSpansForTraceIds.mockImplementation(async (_projectId, traceIds) => ({
      spans: traceIds.flatMap((id) => spans.get(id) ?? []),
      truncated: false,
    }));
    return { summary, store };
  }

  it('loads a conversation subject and anchors on the trace that owns the selected span', async () => {
    const { summary, store } = conversationFixture();
    store.getConversationSpan.mockImplementation(async () => {
      const span = traceSpan({
        trace_id: 't-1',
        span_id: 's-1',
        name: 's-1',
        start_ms: 10,
        end_ms: 11,
        conversation_id: 'conv-1',
      });
      return span;
    });
    const app = appFor(summary, store, { traceDetailSubjectCacheTtlMs: 0 });

    const res = await app.request(`${PROJECT_PATH}/conversations/conv-1/detail?anchorSpanId=s-1`);

    expect(res.status).toBe(200);
    expect(store.getConversationSpan).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      'conv-1',
      's-1',
      expect.objectContaining({ signal: expect.anything() }),
    );
    await expect(res.json()).resolves.toMatchObject({
      conversationId: 'conv-1',
      hasExplicitConversation: true,
      anchor: { traceId: 't-1', spanId: 's-1' },
      trace: { traceId: 't-1' },
    });
  });

  it('defaults the anchor to the conversation newest trace', async () => {
    const { summary, store } = conversationFixture();
    const app = appFor(summary, store, { traceDetailSubjectCacheTtlMs: 0 });

    const res = await app.request(`${PROJECT_PATH}/conversations/conv-1/detail`);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      conversationId: 'conv-1',
      anchor: { traceId: 't-2', spanId: null },
      trace: { traceId: 't-2' },
    });
  });

  it('returns 404 when the conversation has no traces', async () => {
    const summary = summaryStub();
    summary.listTraces.mockResolvedValue([]);
    const store = traceStoreStub();
    const app = appFor(summary, store, { traceDetailSubjectCacheTtlMs: 0 });

    const res = await app.request(`${PROJECT_PATH}/conversations/missing/detail`);

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ error: 'session not found' });
    expect(store.listTraceSpansForTraceIds).not.toHaveBeenCalled();
  });
});
