import { describe, expect, it, vi, type Mock } from 'vitest';
import type { BlobBody, BlobPutInput, BlobPutStreamInput } from '@provon/observability/blob-store';
import type { TraceStore } from '@provon/observability/trace/store';
import type { GatewayTelemetrySinkWrite } from './telemetry-sink.js';
import { TelemetryMeteringRecorder } from '../bindings/telemetry-metering.js';
import { writeGatewayTelemetry } from './telemetry-writer.js';

const PROJECT_ID = 'project_1';
const LARGE_REQUEST_BODY = JSON.stringify({ prompt: 'r'.repeat(300 * 1024) });
const LARGE_RESPONSE_BODY = JSON.stringify({ output: 's'.repeat(300 * 1024) });
const LARGE_MESSAGE = 'm'.repeat(300 * 1024);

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
  const putStream = vi.fn(async (input: BlobPutStreamInput) => {
    const bytes = new Uint8Array(await new Response(input.body).arrayBuffer());
    writes.set(input.key, bytes);
    return { key: input.key, sizeBytes: bytes.byteLength, contentHash: 'stub-content-hash' };
  });
  const get = vi.fn(async (key: string) => writes.get(key) ?? null);
  return { store: { put, putStream, get }, put, putStream, get };
}

function traceStoreStub(
  appendSpans: Mock<TraceStore['appendSpans']> = vi.fn<TraceStore['appendSpans']>(
    async () => undefined,
  ),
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
    getTraceOverview: vi.fn(async () => ({ summary: null, spanSummaries: [] })),
    getSpan: vi.fn(async () => null),
    listSpans: vi.fn(async () => ({
      spans: [],
      pagination: { limit: 100, nextCursor: null },
    })),
    countSpans: vi.fn(async () => 0),
    clear: vi.fn(async () => {}),
  };
  return { store, appendSpans };
}

describe('writeGatewayTelemetry', () => {
  it.each(['gateway', 'internal'] as const)(
    'meters only selected Gateway capture, origin=%s',
    async (origin) => {
      const write = gatewayTelemetryWrite();
      write.origin = origin;
      const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
      const { store: traceStore, appendSpans } = traceStoreStub();
      await writeGatewayTelemetry({
        write,
        traceStore,
        telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
      });
      expect(appendSpans).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledTimes(origin === 'gateway' ? 1 : 0);
    },
  );

  it('does not meter a failed append and propagates a failed metering write', async () => {
    const commit = vi.fn(async () => ({ committed: true, factsCommitted: 1 }));
    const failingAppend = vi.fn<TraceStore['appendSpans']>(async () => {
      throw new Error('append failed');
    });
    const input = {
      write: gatewayTelemetryWrite(),
      traceStore: traceStoreStub(failingAppend).store,
      telemetryMetering: new TelemetryMeteringRecorder({ commit } as never),
    };
    await expect(writeGatewayTelemetry(input)).rejects.toThrow('append failed');
    expect(commit).not.toHaveBeenCalled();
    input.traceStore = traceStoreStub().store;
    commit.mockRejectedValueOnce(new Error('metering failed'));
    await expect(writeGatewayTelemetry(input)).rejects.toThrow('metering failed');
  });
  it('externalizes oversized Gateway payloads before validating the span', async () => {
    const { store: blobStore } = recordingBlobStore();
    const { store: traceStore, appendSpans } = traceStoreStub();

    await writeGatewayTelemetry({
      write: gatewayTelemetryWrite(),
      traceStore,
      blobStore,
    });

    expect(appendSpans).toHaveBeenCalledOnce();
    const rootSpan = appendSpans.mock.calls[0]![1][0]!.sourceSpan;
    const inferenceSpan = appendSpans.mock.calls[0]![1][1]!.sourceSpan;
    const requestBody = attachmentReference(rootSpan.attributes['provon.trace.request.body']);
    const responseBody = attachmentReference(rootSpan.attributes['provon.trace.response.body']);
    const inputMessages = inferenceSpan.attributes['gen_ai.input.messages'] as Array<{
      content: unknown;
    }>;
    const message = attachmentReference(inputMessages[0]?.content);

    expect(requestBody).toMatchObject({
      mimeType: 'application/json',
      sizeBytes: new TextEncoder().encode(LARGE_REQUEST_BODY).byteLength,
      source: 'request_body',
    });
    expect(responseBody).toMatchObject({
      mimeType: 'application/json',
      sizeBytes: new TextEncoder().encode(LARGE_RESPONSE_BODY).byteLength,
      source: 'response_body',
    });
    expect(message).toMatchObject({
      mimeType: 'text/plain',
      sizeBytes: new TextEncoder().encode(LARGE_MESSAGE).byteLength,
      source: 'large_text',
    });
    expect(rootSpan.gen_ai).toBeNull();
    expect(inferenceSpan).toMatchObject({
      name: 'chat gpt-test',
      kind: 'CLIENT',
      end_ms: 1_100,
    });
    expect(inferenceSpan.attributes['gen_ai.output.messages']).toEqual([
      { role: 'assistant', content: 'done' },
    ]);
    await expect(blobStore.get(requestBody.blobKey)).resolves.not.toBeNull();
    await expect(blobStore.get(responseBody.blobKey)).resolves.not.toBeNull();
    await expect(blobStore.get(message.blobKey)).resolves.not.toBeNull();
  });
});

function gatewayTelemetryWrite(): GatewayTelemetrySinkWrite {
  return {
    origin: 'gateway',
    organizationId: 'org_1',
    telemetry: {
      request: {
        id: 'req_large',
        traceId: 'req_large',
        project: PROJECT_ID,
        actorType: 'api_key',
        actorApiKeyId: 'key_1',
        provider: 'unified',
        upstreamProvider: 'openai',
        upstreamAuthType: 'byok',
        target: null,
        credential: null,
        method: 'POST',
        path: '/chat/completions',
        upstreamUrl: 'https://api.openai.test/v1/chat/completions',
        requestModel: 'gpt-test',
        stream: false,
        bodySizeBytes: new TextEncoder().encode(LARGE_REQUEST_BODY).byteLength,
        bodyPreview: null,
        bodyAttachment: {
          contentType: 'application/json',
          content: LARGE_REQUEST_BODY,
          source: 'request_body',
        },
        contextAttributes: {},
        genAI: {
          inputMessages: [{ role: 'user', content: LARGE_MESSAGE }],
        },
        guardrailDecisions: [],
        guardrailMode: 'off',
      },
      response: {
        status: 200,
        responseModel: 'gpt-test',
        responseId: 'response_large',
        finishReasons: ['stop'],
        usage: { inputTokens: 10, outputTokens: 20 },
        bodySizeBytes: new TextEncoder().encode(LARGE_RESPONSE_BODY).byteLength,
        bodyPreview: null,
        bodyAttachment: {
          contentType: 'application/json',
          content: LARGE_RESPONSE_BODY,
          source: 'response_body',
        },
        ttftMs: null,
        durationMs: 100,
        errorType: null,
        errorClassification: null,
        genAI: {
          outputMessages: [{ role: 'assistant', content: 'done' }],
        },
      },
      startedAtMs: 1_000,
      endedAtMs: 1_100,
      cost: {
        input_cost_usd: 0,
        output_cost_usd: 0,
        reasoning_output_cost_usd: null,
        cache_creation_input_cost_usd: null,
        cache_read_input_cost_usd: null,
        total_cost_usd: 0,
        cost_details: {},
        model_price_id: null,
        matched_model_name: null,
        pricing_tier_id: null,
        pricing_tier_name: null,
        pricing_source: 'unmatched',
      },
    },
    attemptSpans: [
      {
        user_id: null,
        conversation_id: null,
        trace_id: 'req_large',
        span_id: 'attempt_1',
        parent_span_id: 'req_large',
        name: 'chat gpt-test',
        kind: 'CLIENT',
        start_ms: 1_010,
        end_ms: 1_050,
        status: 'OK',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'openai',
          'gen_ai.request.model': 'gpt-test',
        },
        resource_attributes: {},
        scope_name: null,
        events: [],
        user: null,
        gen_ai: null,
      },
    ],
  };
}

function attachmentReference(value: unknown): {
  blobKey: string;
  mimeType: string;
  sizeBytes: number;
  source: string;
} {
  const reference = (
    value as {
      trace_attachment?: {
        blobKey?: unknown;
        mimeType?: unknown;
        sizeBytes?: unknown;
        source?: unknown;
      };
    }
  ).trace_attachment;
  expect(reference).toBeDefined();
  expect(typeof reference?.blobKey).toBe('string');
  expect(typeof reference?.mimeType).toBe('string');
  expect(typeof reference?.sizeBytes).toBe('number');
  expect(typeof reference?.source).toBe('string');
  return reference as {
    blobKey: string;
    mimeType: string;
    sizeBytes: number;
    source: string;
  };
}
