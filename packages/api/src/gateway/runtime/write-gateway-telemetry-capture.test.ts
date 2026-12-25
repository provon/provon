import { describe, expect, it, vi, type Mock } from 'vitest';
import type { TraceStore } from '@provon/observability/trace/store';
import type { OTelSpan } from '@provon/telemetry-schema';
import { TelemetryMeteringRecorder } from '../../bindings/telemetry-metering.js';
import type { GatewayTelemetrySinkWrite } from '../telemetry-sink.js';
import { writeGatewayTelemetry } from './invoker.js';

const ORG_ID = 'org_1';
const PROJECT_ID = 'project_1';

function traceStoreStub(
  appendSpans: Mock<TraceStore['appendSpans']> = vi.fn(async () => undefined),
) {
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
    materializeSummariesForTraceIds: vi.fn(async () => undefined),
  };
  return { store, appendSpans };
}

function requestSummary(
  overrides: Partial<Parameters<typeof writeGatewayTelemetry>[0]['requestSummary']> = {},
) {
  return {
    id: 'req_1',
    traceId: 'trace_1',
    project: PROJECT_ID,
    actorType: 'api_key',
    provider: 'openai',
    upstreamProvider: 'openai',
    upstreamAuthType: 'api_key',
    method: 'POST',
    path: '/v1/chat/completions',
    upstreamUrl: 'https://api.openai.com/v1/chat/completions',
    stream: false,
    bodySizeBytes: 12,
    decisionActions: [],
    ...overrides,
  } as Parameters<typeof writeGatewayTelemetry>[0]['requestSummary'];
}

function jsonResponse(status: number) {
  return new Response(JSON.stringify({ ok: true }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Cross-layer contract: the external Gateway reservation settles its neutral usage
 * event (the OSS model-credit-reservation/wallet hook) independently of project trace-capture
 * settings. When the project disables capture (mode 'off'), settlement still runs
 * but the telemetry port must receive zero facts — this is NOT substituted by
 * setting origin='internal' (which is the platform-internal free producer).
 */
describe('writeGatewayTelemetry capture gate vs usage settlement', () => {
  it('capture off: settles the external gateway event but records zero telemetry facts', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    const recordSpans = vi.spyOn(recorder, 'recordSpans');
    const { store, appendSpans } = traceStoreStub();
    const onResponseSummary = vi.fn(async () => undefined);

    await writeGatewayTelemetry({
      origin: 'gateway',
      telemetryMetering: recorder,
      traceStore: store,
      organizationId: ORG_ID,
      requestSummary: requestSummary(),
      response: jsonResponse(200),
      responseShape: 'json',
      attemptSpans: [] as OTelSpan[],
      startedAtMs: 1_000,
      now: () => 1_100,
      previewBytes: 0,
      maxResponseCaptureBytes: 1_000_000,
      traceCapture: { mode: 'off' },
      onResponseSummary,
    });

    // External gateway lifecycle settlement hook ran (the 1 Event tally) and
    // received the real parsed response summary (status) — not a blind no-op.
    expect(onResponseSummary).toHaveBeenCalledOnce();
    expect(onResponseSummary).toHaveBeenCalledWith(expect.objectContaining({ status: 200 }));
    // But capture is off: no spans persisted, no telemetry port fact.
    expect(appendSpans).not.toHaveBeenCalled();
    expect(recordSpans).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('capture all: settles and meters gateway_capture spans', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const recorder = new TelemetryMeteringRecorder({ commit } as never);
    const recordSpans = vi.spyOn(recorder, 'recordSpans');
    const { store, appendSpans } = traceStoreStub();
    const onResponseSummary = vi.fn(async () => undefined);

    await writeGatewayTelemetry({
      origin: 'gateway',
      telemetryMetering: recorder,
      traceStore: store,
      organizationId: ORG_ID,
      requestSummary: requestSummary(),
      response: jsonResponse(200),
      responseShape: 'json',
      attemptSpans: [] as OTelSpan[],
      startedAtMs: 1_000,
      now: () => 1_100,
      previewBytes: 0,
      maxResponseCaptureBytes: 1_000_000,
      traceCapture: { mode: 'all' },
      onResponseSummary,
    });

    expect(onResponseSummary).toHaveBeenCalledOnce();
    expect(onResponseSummary).toHaveBeenCalledWith(expect.objectContaining({ status: 200 }));
    expect(appendSpans).toHaveBeenCalledOnce();
    expect(recordSpans).toHaveBeenCalledOnce();
    expect(recordSpans).toHaveBeenCalledWith(
      expect.objectContaining({ producer: 'gateway_capture' }),
    );
    expect(commit).toHaveBeenCalled();
  });

  it('capture filtered: a healthy 200 with no matching filter meters zero, while a 4xx failed_response is captured', async () => {
    // Healthy success with no active filter: no signal matches → the telemetry
    // port must stay 0 even though origin is gateway.
    const okCommit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const okRecorder = new TelemetryMeteringRecorder({ commit: okCommit } as never);
    const okRecordSpans = vi.spyOn(okRecorder, 'recordSpans');
    const okStore = traceStoreStub();

    await writeGatewayTelemetry({
      origin: 'gateway',
      telemetryMetering: okRecorder,
      traceStore: okStore.store,
      organizationId: ORG_ID,
      requestSummary: requestSummary(),
      response: jsonResponse(200),
      responseShape: 'json',
      attemptSpans: [] as OTelSpan[],
      startedAtMs: 1_000,
      now: () => 1_100,
      previewBytes: 0,
      maxResponseCaptureBytes: 1_000_000,
      traceCapture: { mode: 'filtered' },
      onResponseSummary: vi.fn(async () => undefined),
    });
    expect(okStore.appendSpans).not.toHaveBeenCalled();
    expect(okRecordSpans).not.toHaveBeenCalled();
    expect(okCommit).not.toHaveBeenCalled();

    // A 4xx response matches the projected failed_response evidence filter → captured.
    const badCommit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const badRecorder = new TelemetryMeteringRecorder({ commit: badCommit } as never);
    const badRecordSpans = vi.spyOn(badRecorder, 'recordSpans');
    const badStore = traceStoreStub();

    await writeGatewayTelemetry({
      origin: 'gateway',
      telemetryMetering: badRecorder,
      traceStore: badStore.store,
      organizationId: ORG_ID,
      requestSummary: requestSummary(),
      response: jsonResponse(429),
      responseShape: 'json',
      attemptSpans: [] as OTelSpan[],
      startedAtMs: 2_000,
      now: () => 2_100,
      previewBytes: 0,
      maxResponseCaptureBytes: 1_000_000,
      traceCapture: { mode: 'filtered', filters: [{ type: 'failed_response' }] },
      onResponseSummary: vi.fn(async () => undefined),
    });
    expect(badStore.appendSpans).toHaveBeenCalledOnce();
    expect(badRecordSpans).toHaveBeenCalledOnce();
    expect(badCommit).toHaveBeenCalled();
  });

  it('materializes the capability projection into serializable data before a sink write', async () => {
    const writes: GatewayTelemetrySinkWrite[] = [];
    const sink = {
      write: vi.fn(async (write: GatewayTelemetrySinkWrite) => {
        writes.push(write);
      }),
    };
    const contribution = {
      attributes: { 'provon.guard.mode': 'audit' },
      events: [{ name: 'provon.guard.match', time_ms: 1_100 }],
    };
    const contributeTelemetry = vi.fn(() => contribution);

    await writeGatewayTelemetry({
      origin: 'gateway',
      gatewayTelemetrySink: sink,
      organizationId: ORG_ID,
      requestSummary: requestSummary(),
      contributeTelemetry,
      response: jsonResponse(200),
      responseShape: 'json',
      attemptSpans: [] as OTelSpan[],
      startedAtMs: 1_000,
      now: () => 1_100,
      previewBytes: 0,
      maxResponseCaptureBytes: 1_000_000,
      traceCapture: { mode: 'all' },
      onResponseSummary: vi.fn(async () => undefined),
    });

    expect(contributeTelemetry).toHaveBeenCalledOnce();
    const write = writes[0]!;
    // The factory ran with the final end timestamp and its result is attached as
    // plain data...
    expect(contributeTelemetry).toHaveBeenCalledWith(write.telemetry.endedAtMs);
    expect(write.telemetry.request.telemetryContribution).toEqual(contribution);
    // ...and the live function is not carried on the serializable summary.
    expect(
      (write.telemetry.request as Record<string, unknown>).contributeTelemetry,
    ).toBeUndefined();
    // A JSON durable boundary (for example the Node libSQL queue) keeps it.
    const revived = JSON.parse(JSON.stringify(write)) as GatewayTelemetrySinkWrite;
    expect(revived.telemetry.request.telemetryContribution).toEqual(contribution);
  });
});
