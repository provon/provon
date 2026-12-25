import { describe, expect, it, vi, type Mock } from 'vitest';
import type { BlobBody, BlobPutInput } from '@provon/observability/blob-store';
import type { RequestContext } from '@provon/auth/request-context';
import { SingleTenantAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { OTelSpan } from '@provon/telemetry-schema';
import { OTelSpanSchema } from '@provon/telemetry-schema';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import {
  buildTraceSpanSummaries,
  type TraceOverview,
  type TraceOverviewSummary,
} from '@provon/observability/trace/overview';
import type { SpanListResult, TraceStore } from '@provon/observability/trace/store';
import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import type {
  ObservedUserSummary,
  TelemetrySummaryQueryService,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';
import { traceAttachmentBlobKey } from '@provon/observability/trace/blob-keys';
import { createTraceRoutes, type TraceRoutesOptions } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';
const DEFAULT_PROJECT_API_PATH = `/v1/projects/${TEST_PROJECT_ID}`;

type SummaryService = TelemetrySummaryQueryService & GuardrailQueryService;

/**
 * Minimal recording BlobStore double: records put writes for direct assertions.
 * No stream assembly, prefix listing/deletion, or query behavior lives here.
 */
function recordingBlobStore() {
  const writes = new Map<string, BlobBody>();
  const put = vi.fn(async (input: BlobPutInput) => {
    writes.set(input.key, input.body);
    return {
      key: input.key,
      sizeBytes:
        typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body.byteLength,
      contentHash: 'stub-content-hash',
    };
  });
  const get = vi.fn(async (key: string) => writes.get(key) ?? null);
  return { store: { put, get }, put, get };
}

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

function userRow(partial: Partial<ObservedUserSummary> = {}): ObservedUserSummary {
  return {
    user_id: 'user-fixture',
    user_hash: null,
    first_seen_at: 0,
    last_seen_at: 0,
    trace_count: 0,
    conversation_count: 0,
    span_count: 0,
    error_span_count: 0,
    status: 'OK',
    environments: [],
    models: [],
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

function defaultOverviewSummary(
  overrides: Partial<TraceOverviewSummary> = {},
): TraceOverviewSummary {
  return {
    traceId: 'trace_limit',
    rootSpanId: null,
    rootSpanName: 'root',
    startMs: 1,
    endMs: 3,
    durationMs: 2,
    spanCount: 3,
    errorSpanCount: 0,
    totalCostUsd: null,
    environment: null,
    modelId: null,
    providerName: null,
    spanType: null,
    userId: null,
    conversationId: null,
    inputPreview: null,
    outputPreview: null,
    ...overrides,
  };
}

type ExtraRouteOptions = Pick<
  TraceRoutesOptions,
  'blobStore' | 'traceOverviewDefaultSpanLimit' | 'traceOverviewMaxResponseBytes'
>;

function appFor(summary: SummaryService, store: TraceStore, extra: ExtraRouteOptions = {}) {
  return createTraceRoutes({
    traceStore: store,
    summaryQueryService: summary,
    authResolver: new SingleTenantAuthResolver({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
    }),
    ...extra,
  });
}

function expectOneDayRange(value: unknown): void {
  expect(value).toEqual({
    startMs: expect.any(Number),
    endMs: expect.any(Number),
  });
  const range = value as { startMs: number; endMs: number };
  expect(range.endMs - range.startMs).toBe(24 * 60 * 60 * 1000);
}

describe('trace attachment route', () => {
  it('defaults trace list range to the last day when range is omitted', async () => {
    const summary = summaryStub();
    summary.listTraces.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      return options.range && options.range.startMs === 0 && options.range.endMs === 10
        ? []
        : [traceRow({ trace_id: 'trace_search', started_at: Date.now() })];
    });
    const app = appFor(summary, traceStoreStub());

    const missingRange = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces?query=trace_search`);
    expect(missingRange.status).toBe(200);
    await expect(missingRange.json()).resolves.toMatchObject({
      traces: [{ trace_id: 'trace_search' }],
    });

    const withRange = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces?query=trace_search&range=0-10`,
    );
    expect(withRange.status).toBe(200);
    await expect(withRange.json()).resolves.toMatchObject({ traces: [] });

    expectOneDayRange(summary.listTraces.mock.calls[0]![1]!.range);
    expect(summary.listTraces.mock.calls[1]![1]!.range).toEqual({ startMs: 0, endMs: 10 });
  });

  it('allows trace searchType with the default range', async () => {
    const summary = summaryStub();
    summary.listTraces.mockResolvedValue([]);
    const app = appFor(summary, traceStoreStub());

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces?searchType=content`);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ traces: [] });
    expect(summary.listTraces.mock.calls[0]![1]!.searchType).toEqual(['content']);
    expectOneDayRange(summary.listTraces.mock.calls[0]![1]!.range);
  });

  it('returns trace statistics from the static stats route', async () => {
    const summary = summaryStub();
    summary.getTraceStats.mockResolvedValue({
      start_ms: 0,
      end_ms: 600000,
      bucket_ms: 600000,
      buckets: [{ bucket_start_ms: 0, trace_count: 1, error_trace_count: 0 }],
      issue_counts: { all: 1, errors: 0, guardrails: 0 },
    });
    const app = appFor(summary, traceStoreStub());

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces/stats?range=0-600000`);

    expect(res.status).toBe(200);
    expect(summary.getTraceStats.mock.calls[0]![1].range).toEqual({ startMs: 0, endMs: 600000 });
    await expect(res.json()).resolves.toMatchObject({
      start_ms: 0,
      end_ms: 600000,
      buckets: [{ trace_count: 1, error_trace_count: 0 }],
    });
  });

  it('defaults and applies range to conversation and user list APIs', async () => {
    const summary = summaryStub();
    summary.listConversations.mockResolvedValue([]);
    summary.listUsers.mockResolvedValue([]);
    const app = appFor(summary, traceStoreStub());

    const missingConversations = await app.request(`${DEFAULT_PROJECT_API_PATH}/conversations`);
    expect(missingConversations.status).toBe(200);
    expectOneDayRange(summary.listConversations.mock.calls[0]![1]!.range);

    const conversations = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/conversations?range=50-150`,
    );
    expect(conversations.status).toBe(200);
    expect(summary.listConversations.mock.calls[1]![1]!.range).toEqual({
      startMs: 50,
      endMs: 150,
    });

    const missingUsers = await app.request(`${DEFAULT_PROJECT_API_PATH}/observed-users`);
    expect(missingUsers.status).toBe(200);
    expectOneDayRange(summary.listUsers.mock.calls[0]![1]!.range);

    const users = await app.request(`${DEFAULT_PROJECT_API_PATH}/observed-users?range=50-150`);
    expect(users.status).toBe(200);
    expect(summary.listUsers.mock.calls[1]![1]!.range).toEqual({ startMs: 50, endMs: 150 });
  });

  it('forwards conversation searchType and issue filters', async () => {
    const summary = summaryStub();
    summary.listConversations.mockResolvedValue([]);
    const app = appFor(summary, traceStoreStub());

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/conversations?search=conv&searchType=output&issue=errors&range=0-10`,
    );

    expect(res.status).toBe(200);
    expect(summary.listConversations.mock.calls[0]![1]).toMatchObject({
      search: 'conv',
      searchType: ['output'],
      issue: 'errors',
      range: { startMs: 0, endMs: 10 },
    });
  });

  it('loads an observed user detail outside the default list range', async () => {
    const summary = summaryStub();
    summary.listUsers.mockImplementation(async (_projectId, opts) => {
      const options = opts ?? {};
      return options.userId === 'codex-local'
        ? [userRow({ user_id: 'codex-local', trace_count: 1 })]
        : [];
    });
    const app = appFor(summary, traceStoreStub());

    const list = await app.request(`${DEFAULT_PROJECT_API_PATH}/observed-users?search=codex-local`);
    expect(list.status).toBe(200);
    await expect(list.json()).resolves.toMatchObject({ users: [] });

    const detail = await app.request(`${DEFAULT_PROJECT_API_PATH}/observed-users/codex-local`);
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({
      user_id: 'codex-local',
      trace_count: 1,
    });
    // The detail lookup carries the explicit userId and a single-row limit.
    expect(summary.listUsers.mock.calls.at(-1)![1]).toMatchObject({
      limit: 1,
      userId: 'codex-local',
    });

    const missing = await app.request(`${DEFAULT_PROJECT_API_PATH}/observed-users/missing`);
    expect(missing.status).toBe(404);
  });

  it('serves public trace API from the API key project scope', async () => {
    const store = traceStoreStub();
    store.listTraceSpansPage.mockResolvedValue({
      spans: [
        traceSpan({
          trace_id: 'trace_public',
          span_id: 'span_public',
          name: 'span_public',
          start_ms: 1,
          end_ms: 2,
        }),
      ],
      pagination: { limit: 100, nextCursor: null },
    } satisfies SpanListResult);
    const authResolver = new ProjectApiKeyAuthResolver();

    const app = createTraceRoutes({
      traceStore: store,
      summaryQueryService: summaryStub(),
      authResolver,
    });

    const res = await app.request('/v1/traces/trace_public/spans', {
      headers: { authorization: 'Bearer test' },
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      spans: [{ trace_id: 'trace_public', span_id: 'span_public' }],
      pagination: { nextCursor: null },
    });
    expect(authResolver.requestedProjectIds).toEqual([undefined]);
    expect(store.listTraceSpansPage.mock.calls[0]![2]!.limit).toBe(100);
  });

  it('requires API key auth for public trace APIs', async () => {
    const app = appFor(summaryStub(), traceStoreStub());

    const res = await app.request('/v1/traces/trace_public/spans');

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    });
  });

  it('serves a flattened model-call trajectory across trace boundaries', async () => {
    const conversationId = 'conversation-trajectory';
    const rowsById = new Map<string, TraceSummary>([
      [
        'trace-a',
        traceRow({
          trace_id: 'trace-a',
          started_at: 10,
          conversation_id: conversationId,
          root_span_name: 'llm-a1',
        }),
      ],
      [
        'trace-b',
        traceRow({
          trace_id: 'trace-b',
          started_at: 30,
          conversation_id: conversationId,
          root_span_name: 'llm-b1',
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
      if (options.cursor) return [rowsById.get('trace-a')!];
      return [...rowsById.values()].sort((a, b) => b.started_at - a.started_at);
    });
    const store = traceStoreStub();
    const spansByTrace = new Map<string, OTelSpan[]>([
      [
        'trace-a',
        [
          traceSpan({
            trace_id: 'trace-a',
            span_id: 'llm-a1',
            name: 'llm-a1',
            start_ms: 10,
            end_ms: 11,
            conversation_id: conversationId,
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [
                { role: 'system', content: 'You are helpful.' },
                { role: 'user', content: 'first' },
              ],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'first answer' }],
            },
          }),
          traceSpan({
            trace_id: 'trace-a',
            span_id: 'llm-a2',
            name: 'llm-a2',
            start_ms: 20,
            end_ms: 21,
            conversation_id: conversationId,
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [
                { role: 'system', content: 'You are helpful.' },
                { role: 'user', content: 'first' },
                { role: 'assistant', content: 'first answer' },
                { role: 'user', content: 'second' },
              ],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'second answer' }],
            },
          }),
        ],
      ],
      [
        'trace-b',
        [
          traceSpan({
            trace_id: 'trace-b',
            span_id: 'llm-b1',
            name: 'llm-b1',
            start_ms: 30,
            end_ms: 31,
            conversation_id: conversationId,
            attributes: {
              'gen_ai.operation.name': 'chat',
              'gen_ai.input.messages': [{ role: 'user', content: 'third' }],
              'gen_ai.output.messages': [{ role: 'assistant', content: 'third answer' }],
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

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/conversations/${conversationId}/trajectory?anchorTraceId=trace-a`,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      turns: Array<{
        steps: Array<{ model_call: { trace_id: string; span_id: string } }>;
      }>;
      traces?: unknown;
      pagination: { limit: number; prevCursor: string | null; nextCursor: string | null };
    };
    expect(
      body.turns
        .flatMap((turn) => turn.steps)
        .map((step) => [step.model_call.trace_id, step.model_call.span_id]),
    ).toEqual([
      ['trace-a', 'llm-a1'],
      ['trace-a', 'llm-a2'],
      ['trace-b', 'llm-b1'],
    ]);
    expect(body.turns.flatMap((turn) => turn.steps)[1]).toMatchObject({
      model_call: { trace_id: 'trace-a', span_id: 'llm-a2' },
    });
    expect(body.pagination).toEqual({ limit: 50, prevCursor: null, nextCursor: null });
    expect(body).not.toHaveProperty('traces');
  });

  it('rejects trajectory cursor and anchorTraceId together', async () => {
    const summary = summaryStub();
    const app = appFor(summary, traceStoreStub());

    const cursor = encodeURIComponent('after\t1\ttrace-a\tllm-a1');
    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/conversations/conversation-trajectory/trajectory?cursor=${cursor}&anchorTraceId=trace-a`,
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'cursor and anchorTraceId are mutually exclusive',
    });
    expect(summary.listTraces).not.toHaveBeenCalled();
  });

  it('limits trace overview span summaries', async () => {
    const store = traceStoreStub();
    const spans = [
      traceSpan({
        trace_id: 'trace_limit',
        span_id: 'span_1',
        name: 'span_1',
        start_ms: 1,
        end_ms: 2,
      }),
      traceSpan({
        trace_id: 'trace_limit',
        span_id: 'span_2',
        name: 'span_2',
        start_ms: 2,
        end_ms: 3,
      }),
      traceSpan({
        trace_id: 'trace_limit',
        span_id: 'span_3',
        name: 'span_3',
        start_ms: 3,
        end_ms: 4,
      }),
    ];
    store.getTraceOverview.mockImplementation(
      async (_projectId, _traceId, opts): Promise<TraceOverview> => {
        const pageSpans = opts?.spanCursor ? [spans[2]!] : [spans[0]!, spans[1]!];
        return {
          summary: defaultOverviewSummary(),
          spanSummaries: buildTraceSpanSummaries(pageSpans),
          spanLimit: opts?.spanLimit ?? 2,
          nextSpanCursor: opts?.spanCursor ? null : '2\tspan_2',
          hasMoreSpans: !opts?.spanCursor,
          totalSpanCount: 3,
        };
      },
    );
    const app = appFor(summaryStub(), store, { traceOverviewDefaultSpanLimit: 2 });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces/trace_limit`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      spanSummaries: Array<{ spanId: string }>;
      spanLimit: number;
      totalSpanCount: number;
      hasMoreSpans: boolean;
      nextSpanCursor: string;
      summary: { spanCount: number };
    };
    expect(body.spanSummaries.map((node) => node.spanId)).toEqual(['span_1', 'span_2']);
    expect(body.spanLimit).toBe(2);
    expect(body.totalSpanCount).toBe(3);
    expect(body.hasMoreSpans).toBe(true);
    expect(body.nextSpanCursor).toBe('2\tspan_2');
    expect(body.summary.spanCount).toBe(3);
    expect(store.getTraceOverview.mock.calls[0]![2]).toMatchObject({
      spanLimit: 2,
      spanCursor: null,
    });

    const next = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_limit?cursor=${encodeURIComponent(body.nextSpanCursor)}&limit=2`,
    );
    expect(next.status).toBe(200);
    await expect(next.json()).resolves.toMatchObject({
      spanSummaries: [{ spanId: 'span_3' }],
      hasMoreSpans: false,
      nextSpanCursor: null,
      totalSpanCount: 3,
    });
    expect(store.getTraceOverview.mock.calls[1]![2]).toMatchObject({
      spanLimit: 2,
      spanCursor: '2\tspan_2',
    });
  });

  it('returns 404 TRACE_NOT_FOUND when the trace overview is missing', async () => {
    const app = appFor(summaryStub(), traceStoreStub());

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces/trace_missing`);

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: { code: 'TRACE_NOT_FOUND', message: 'Trace not found', details: {} },
    });
  });

  it('rejects oversized trace overview responses', async () => {
    const store = traceStoreStub();
    store.getTraceOverview.mockResolvedValue({
      summary: defaultOverviewSummary(),
      spanSummaries: buildTraceSpanSummaries([
        traceSpan({
          trace_id: 'trace_large',
          span_id: 'span_1',
          name: 'span_1',
          start_ms: 1,
          end_ms: 2,
        }),
        traceSpan({
          trace_id: 'trace_large',
          span_id: 'span_2',
          name: 'span_2',
          start_ms: 2,
          end_ms: 3,
        }),
      ]),
    });
    const app = appFor(summaryStub(), store, { traceOverviewMaxResponseBytes: 32 });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/traces/trace_large`);
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({
      error: 'trace response is too large',
      maxBytes: 32,
    });
  });

  it('serves attachments only when the content hash is referenced by the requested trace', async () => {
    const { store: blobStore } = recordingBlobStore();
    const store = traceStoreStub();
    const body = new Uint8Array([1, 2, 3, 4]);
    const attachmentKey = traceAttachmentBlobKey({
      projectId: TEST_PROJECT_ID,
      timeMs: 0,
      contentHash: 'attachment_1',
    });
    await blobStore.put({ key: attachmentKey, body });
    store.getSpan.mockImplementation(async (_projectId, traceId, spanId) =>
      traceId === 'trace_1' && spanId === 'span_1'
        ? traceSpan({
            trace_id: 'trace_1',
            span_id: 'span_1',
            name: 'span_1',
            start_ms: 1,
            end_ms: 2,
            attributes: {
              attachment: {
                trace_attachment: {
                  contentHash: 'attachment_1',
                  blobKey: attachmentKey,
                  mimeType: 'image/png',
                  sizeBytes: body.byteLength,
                  sha256: 'hash',
                  source: 'data_uri',
                },
              },
            },
          })
        : null,
    );

    const app = appFor(summaryStub(), store, { blobStore });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_1/spans/span_1/attachments/attachment_1`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(body);

    const missing = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_2/spans/span_1/attachments/attachment_1`,
    );
    expect(missing.status).toBe(404);

    const wrongSpan = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_1/spans/missing_span/attachments/attachment_1`,
    );
    expect(wrongSpan.status).toBe(404);
  });

  it('does not serve attachment blobs outside the authenticated project', async () => {
    const { store: blobStore } = recordingBlobStore();
    const store = traceStoreStub();
    const contentHash = 'attachment_scoped';
    const attackerBody = new Uint8Array([9, 9, 9]);
    const currentProjectBody = new Uint8Array([1, 2, 3]);
    const attackerKey = traceAttachmentBlobKey({
      projectId: 'project_other',
      timeMs: 0,
      contentHash,
    });
    const currentKey = traceAttachmentBlobKey({
      projectId: TEST_PROJECT_ID,
      timeMs: 0,
      contentHash,
    });
    await blobStore.put({ key: attackerKey, body: attackerBody });
    store.getSpan.mockImplementation(async (_projectId, traceId, spanId) => {
      if (traceId === 'trace_scoped' && spanId === 'span_1') {
        return traceSpan({
          trace_id: 'trace_scoped',
          span_id: 'span_1',
          name: 'span_1',
          start_ms: 1,
          end_ms: 2,
          attributes: {
            attachment: {
              trace_attachment: {
                contentHash,
                blobKey: attackerKey,
                mimeType: 'image/png',
                sizeBytes: attackerBody.byteLength,
                sha256: 'hash',
                source: 'data_uri',
              },
            },
          },
        });
      }
      if (traceId === 'trace_scoped' && spanId === 'span_2') {
        return traceSpan({
          trace_id: 'trace_scoped',
          span_id: 'span_2',
          name: 'span_2',
          start_ms: 1,
          end_ms: 2,
          attributes: {
            attachment: {
              trace_attachment: {
                contentHash,
                blobKey: currentKey,
                mimeType: 'image/png',
                sizeBytes: currentProjectBody.byteLength,
                sha256: 'hash',
                source: 'data_uri',
              },
            },
          },
        });
      }
      return null;
    });

    const app = appFor(summaryStub(), store, { blobStore });

    const crossProject = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_scoped/spans/span_1/attachments/attachment_scoped`,
    );
    expect(crossProject.status).toBe(404);

    await blobStore.put({ key: currentKey, body: currentProjectBody });

    const currentProject = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_scoped/spans/span_2/attachments/attachment_scoped`,
    );
    expect(currentProject.status).toBe(200);
    expect(new Uint8Array(await currentProject.arrayBuffer())).toEqual(currentProjectBody);
  });

  it('does not trust client-supplied content type and falls back for unsafe attachments', async () => {
    const { store: blobStore } = recordingBlobStore();
    const store = traceStoreStub();
    const attachmentKey = traceAttachmentBlobKey({
      projectId: TEST_PROJECT_ID,
      timeMs: 0,
      contentHash: 'attachment_html',
    });
    await blobStore.put({ key: attachmentKey, body: '<script>alert(1)</script>' });
    store.getSpan.mockResolvedValue(
      traceSpan({
        trace_id: 'trace_1',
        span_id: 'span_1',
        name: 'span_1',
        start_ms: 1,
        end_ms: 2,
        attributes: {
          attachment: {
            trace_attachment: {
              contentHash: 'attachment_html',
              blobKey: attachmentKey,
              mimeType: 'text/html',
              sizeBytes: 25,
              sha256: 'hash',
              source: 'data_uri',
            },
          },
        },
      }),
    );

    const app = appFor(summaryStub(), store, { blobStore });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/traces/trace_1/spans/span_1/attachments/attachment_html?contentType=image/png`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });
});

class ProjectApiKeyAuthResolver implements AuthResolver {
  readonly requestedProjectIds: Array<string | undefined> = [];

  async resolve(_request: Request, requestedProjectId?: string): Promise<RequestContext> {
    this.requestedProjectIds.push(requestedProjectId);
    return {
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'api_key_test',
        apiKeyCapabilities: ['telemetry:read'],
        accessState: 'active',
        apiKeyScope: {
          type: 'project',
          orgId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
        },
      },
    };
  }
}
