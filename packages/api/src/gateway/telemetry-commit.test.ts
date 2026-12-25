import { describe, expect, it, vi, type Mock } from 'vitest';
import type { TraceStore } from '@provon/observability/trace/store';
import type { OTelSpan } from '@provon/telemetry-schema';
import { TelemetryMeteringRecorder } from '../bindings/telemetry-metering.js';
import {
  commitGatewayTelemetryRecords,
  type CommitGatewayTelemetryRecordsInput,
} from './telemetry-commit.js';

const ORG_ID = 'org_1';
const PROJECT_ID = 'project_1';
const TRACE_ID = 'trace_1';

function normalizedSpan(spanId: string): OTelSpan {
  return {
    user_id: null,
    conversation_id: null,
    trace_id: TRACE_ID,
    span_id: spanId,
    parent_span_id: null,
    name: 'POST /v1/chat/completions',
    kind: 'SERVER',
    start_ms: 1_000,
    end_ms: 1_100,
    status: 'OK',
    attributes: {},
    resource_attributes: {},
    scope_name: null,
    events: [],
    user: null,
    gen_ai: null,
  };
}

function preparedSpans() {
  const span = normalizedSpan('span_1');
  return [{ sourceSpan: span, enrichedSpan: span }];
}

function traceStoreStub(appendSpans: Mock<TraceStore['appendSpans']>) {
  const materializeSummariesForTraceIds = vi.fn(async () => undefined);
  const store: TraceStore = {
    appendSpans,
    listTraceSpansForTraceIds: vi.fn(async () => ({ spans: [], truncated: false })),
    listTraceSpansByKeys: vi.fn(async () => []),
    listTraceSpans: vi.fn(async () => []),
    listTraceSpansPage: vi.fn(async () => ({
      spans: [],
      pagination: { limit: 100, nextCursor: null },
    })),
    getTraceOverview: vi.fn(async () => null),
    getSpan: vi.fn(async () => null),
    getConversationSpan: vi.fn(async () => null),
    listSpans: vi.fn(async () => ({
      spans: [],
      pagination: { limit: 100, nextCursor: null },
    })),
    countSpans: vi.fn(async () => 0),
    clear: vi.fn(async () => {}),
    materializeSummariesForTraceIds,
  };
  return { store, appendSpans, materializeSummariesForTraceIds };
}

function baseInput(overrides: Partial<CommitGatewayTelemetryRecordsInput> = {}) {
  return {
    organizationId: ORG_ID,
    projectId: PROJECT_ID,
    traceId: TRACE_ID,
    startedAtMs: 1_000,
    activatedAtMs: 1_100,
    preparedSpans: preparedSpans(),
    meteredSpans: [normalizedSpan('span_1')],
    ...overrides,
  } satisfies Partial<CommitGatewayTelemetryRecordsInput>;
}

describe('commitGatewayTelemetryRecords', () => {
  it('meters only gateway origin after a successful append', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const { store, appendSpans } = traceStoreStub(vi.fn(async () => undefined));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    const recordSpans = vi.spyOn(recorder, 'recordSpans');
    const projectActivated = vi.fn(async () => undefined);
    const requestSummary = vi.fn(async () => undefined);

    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'gateway' as const }),
      traceStore: store,
      telemetryMetering: recorder,
      projectActivationStore: { markProjectActivated: projectActivated },
      traceSummaryMaterializationQueue: { requestTraceSummaryMaterialization: requestSummary },
    });

    expect(appendSpans).toHaveBeenCalledOnce();
    expect(recordSpans).toHaveBeenCalledOnce();
    expect(recordSpans).toHaveBeenCalledWith(
      expect.objectContaining({ producer: 'gateway_capture' }),
    );
    expect(commit).toHaveBeenCalledOnce();
    expect(projectActivated).toHaveBeenCalledOnce();
    expect(requestSummary).toHaveBeenCalledWith(PROJECT_ID, [
      { traceId: TRACE_ID, eventDate: '1970-01-01' },
    ]);
  });

  it('forwards the project retention window so the recorder can grant storage byte-days', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const { store } = traceStoreStub(vi.fn(async () => undefined));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    const recordSpans = vi.spyOn(recorder, 'recordSpans');

    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'gateway' as const, retentionDays: 180 }),
      traceStore: store,
      telemetryMetering: recorder,
    });

    expect(recordSpans).toHaveBeenCalledWith(
      expect.objectContaining({ producer: 'gateway_capture', retentionDays: 180 }),
    );
  });

  it('maps internal origin to platform_internal: the unified entry is called but emits no ledger fact', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const { store, appendSpans } = traceStoreStub(vi.fn(async () => undefined));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    const recordSpans = vi.spyOn(recorder, 'recordSpans');

    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'internal' as const }),
      traceStore: store,
      telemetryMetering: recorder,
    });

    expect(appendSpans).toHaveBeenCalledOnce();
    // The entry is unified: the tail always calls the recorder; the producer
    // classification (not a SpanKind inspection) keeps platform_internal free.
    expect(recordSpans).toHaveBeenCalledOnce();
    expect(recordSpans).toHaveBeenCalledWith(
      expect.objectContaining({ producer: 'platform_internal' }),
    );
    expect(commit).not.toHaveBeenCalled();
  });

  it('calls the recorder only after appendSpans resolves, not before', async () => {
    const appendOrder: string[] = [];
    const { store } = traceStoreStub(
      vi.fn(async () => {
        appendOrder.push('appendSpans');
      }),
    );
    const recorder = new TelemetryMeteringRecorder({
      commit: async () => ({ committed: false, factsCommitted: 0 }),
    } as never);
    vi.spyOn(recorder, 'recordSpans').mockImplementation(async () => {
      appendOrder.push('recordSpans');
    });
    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'gateway' as const }),
      traceStore: store,
      telemetryMetering: recorder,
    });
    expect(appendOrder).toEqual(['appendSpans', 'recordSpans']);
  });

  it('stops at a failed append before metering, activation, or summaries', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const failingAppend = vi.fn<TraceStore['appendSpans']>(async () => {
      throw new Error('append unavailable');
    });
    const { store, materializeSummariesForTraceIds } = traceStoreStub(failingAppend);
    const projectActivated = vi.fn(async () => undefined);

    await expect(
      commitGatewayTelemetryRecords({
        ...baseInput({ origin: 'gateway' as const }),
        traceStore: store,
        telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
        projectActivationStore: { markProjectActivated: projectActivated },
      }),
    ).rejects.toThrow('append unavailable');

    expect(commit).not.toHaveBeenCalled();
    expect(projectActivated).not.toHaveBeenCalled();
    expect(materializeSummariesForTraceIds).not.toHaveBeenCalled();
  });

  it('propagates a metering failure and skips summary materialization', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const { store, materializeSummariesForTraceIds } = traceStoreStub(vi.fn(async () => undefined));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    vi.spyOn(recorder, 'recordSpans').mockRejectedValueOnce(new Error('meter unavailable'));

    await expect(
      commitGatewayTelemetryRecords({
        ...baseInput({ origin: 'gateway' as const }),
        traceStore: store,
        telemetryMetering: recorder,
      }),
    ).rejects.toThrow('meter unavailable');

    expect(materializeSummariesForTraceIds).not.toHaveBeenCalled();
  });

  it('falls back to inline materialization when no queue is configured', async () => {
    const { store, appendSpans, materializeSummariesForTraceIds } = traceStoreStub(
      vi.fn(async () => undefined),
    );

    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'internal' as const }),
      traceStore: store,
    });

    expect(appendSpans).toHaveBeenCalledOnce();
    expect(materializeSummariesForTraceIds).toHaveBeenCalledWith(PROJECT_ID, [TRACE_ID]);
  });

  it('forwards queue append provenance sources and omits the option when none exist', async () => {
    const { store, appendSpans } = traceStoreStub(vi.fn(async () => undefined));
    const sources = [
      {
        jobId: 'gateway:trace_1',
        idempotencyKey: 'gateway-trace:v2:org_1:project_1:trace_1:1000:1100',
        firstRecordIndex: 0,
        recordCount: 1,
      },
    ];

    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'gateway' as const, appendSources: sources }),
      traceStore: store,
    });
    expect(appendSpans).toHaveBeenCalledWith(PROJECT_ID, preparedSpans(), { sources });

    appendSpans.mockClear();
    await commitGatewayTelemetryRecords({
      ...baseInput({ origin: 'gateway' as const }),
      traceStore: store,
    });
    expect(appendSpans).toHaveBeenCalledWith(PROJECT_ID, preparedSpans(), undefined);
  });
});
