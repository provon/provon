import { describe, expect, it, vi, type Mock } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { OTelSpanSchema, type OTelSpan } from '@provon/telemetry-schema';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import { trajectoryStepContentKey } from '@provon/observability/conversation/trajectory-outline';
import { createTraceRoutes } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';
const PROJECT_PATH = `/v1/projects/${TEST_PROJECT_ID}`;
const CONTENT_PATH = `${PROJECT_PATH}/trajectory/content`;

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

function post(app: ReturnType<typeof createTraceRoutes>, body: unknown) {
  return app.request(CONTENT_PATH, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

function appFor(summary: SummaryService, store: TraceStore) {
  return createTraceRoutes({
    traceStore: store,
    summaryQueryService: summary,
    authResolver: new SingleTenantAuthResolver({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
    }),
  });
}

describe('trajectory content route', () => {
  it('resolves batched step content refs', async () => {
    const store = traceStoreStub();
    const llmSpan = traceSpan({
      trace_id: 't-1',
      span_id: 'llm-1',
      name: 'llm-1',
      start_ms: 10,
      end_ms: 11,
      conversation_id: 'conv-1',
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.input.messages': [{ role: 'user', content: 'hello' }],
        'gen_ai.output.messages': [{ role: 'assistant', content: 'hi there' }],
      },
    });
    store.listTraceSpansByKeys.mockImplementation(async (_projectId, keys) =>
      keys.flatMap((key) => (key.traceId === 't-1' && key.spanId === 'llm-1' ? [llmSpan] : [])),
    );
    const app = appFor(summaryStub(), store);

    const res = await post(app, {
      refs: [{ currentSpan: { traceId: 't-1', spanId: 'llm-1' }, previousSpan: null }],
    });

    expect(res.status).toBe(200);
    // Only the addressed span keys are read back by the on-demand content tier.
    expect(store.listTraceSpansByKeys).toHaveBeenCalledTimes(1);
    expect(store.listTraceSpansByKeys.mock.calls[0]![1]).toEqual([
      { traceId: 't-1', spanId: 'llm-1' },
    ]);
    const body = await res.json();
    const entry =
      body.contents[
        trajectoryStepContentKey({
          currentSpan: { traceId: 't-1', spanId: 'llm-1' },
          previousSpan: null,
        })
      ];
    expect(entry).toMatchObject({
      input_messages: [{ role: 'user', content: 'hello' }],
      output_messages: [{ role: 'assistant', content: 'hi there' }],
    });
  });

  it('rejects a body without a refs array', async () => {
    const app = appFor(summaryStub(), traceStoreStub());

    const res = await post(app, { nope: [] });

    expect(res.status).toBe(400);
  });

  it('rejects a malformed ref', async () => {
    const app = appFor(summaryStub(), traceStoreStub());
    const res = await post(app, {
      refs: [{ currentSpan: { traceId: 't-1' }, previousSpan: null }],
    });
    expect(res.status).toBe(400);
  });

  it('rejects a batch larger than the ref cap', async () => {
    const app = appFor(summaryStub(), traceStoreStub());
    const refs = Array.from({ length: 65 }, (_, index) => ({
      currentSpan: { traceId: 't-1', spanId: `span-${index}` },
      previousSpan: null,
    }));
    const res = await post(app, { refs });
    expect(res.status).toBe(400);
  });

  it('accepts an empty refs batch', async () => {
    const store = traceStoreStub();
    const app = appFor(summaryStub(), store);
    const res = await post(app, { refs: [] });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ contents: {} });
    // An empty batch never reaches the payload reader.
    expect(store.listTraceSpansByKeys).not.toHaveBeenCalled();
  });
});
