import type { GatewayTelemetrySinkWrite } from '@provon/api/gateway/telemetry-sink';

import type { BlobBody, BlobPutInput, BlobPutStreamInput } from '@provon/observability/blob-store';
import { describe, expect, it, vi } from 'vitest';
import type { CloudflareQueueBinding } from '../platform/queues/queue-message.js';
import type { GatewayTelemetryQueueMessage } from './telemetry-sink.js';
import {
  PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES,
  createWorkerGatewayTelemetryQueueSink,
  gatewayTelemetryQueueMessageBytes,
  isGatewayTelemetryQueueMessage,
} from './telemetry-sink.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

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
  const del = vi.fn(async (key: string) => {
    writes.delete(key);
  });
  return { store: { put, putStream, get, delete: del }, put, putStream, get, delete: del };
}

function queueBinding() {
  const send = vi.fn<CloudflareQueueBinding<GatewayTelemetryQueueMessage>['send']>(async () => ({
    metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
  }));
  return { send };
}

describe('createWorkerGatewayTelemetryQueueSink', () => {
  it('stages large spans and queues only a descriptor below the byte budget', async () => {
    const binding = queueBinding();
    const { store: blobStore } = recordingBlobStore();
    const payload = gatewayTelemetryWrite('x'.repeat(300 * 1024));

    await createWorkerGatewayTelemetryQueueSink(binding, blobStore, () => 1234).write(payload);

    const message = binding.send.mock.calls[0]?.[0];
    expect(isGatewayTelemetryQueueMessage(message)).toBe(true);
    expect(gatewayTelemetryQueueMessageBytes(message!)).toBeLessThan(
      PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES,
    );
    expect(message).not.toHaveProperty('payload');

    const staged = JSON.parse(String(await blobStore.get(message!.staging.blobKey)));
    const serverAttributes = staged.spans[0].attributes;
    const inferenceAttributes = staged.spans[1].attributes;
    expect(serverAttributes['provon.trace.request.body'].trace_attachment).toMatchObject({
      source: 'request_body',
      blobKey: expect.any(String),
    });
    expect(serverAttributes['provon.trace.response.body'].trace_attachment).toMatchObject({
      source: 'response_body',
      blobKey: expect.any(String),
    });
    expect(
      inferenceAttributes['gen_ai.output.messages'][0].parts[0].content.trace_attachment,
    ).toMatchObject({
      source: 'large_text',
      blobKey: expect.any(String),
    });
    expect(inferenceAttributes['gen_ai.cost.total.usd']).toBe(0.003);
    expect(inferenceAttributes['gen_ai.cost.pricing_source']).toBe('custom');
    expect(JSON.stringify(message)).not.toContain('pricingTiers');
  });

  it('carries internal origin without putting a billing field on spans', async () => {
    const binding = queueBinding();
    const { store: blobStore } = recordingBlobStore();
    const payload = gatewayTelemetryWrite('ok');
    payload.origin = 'internal';
    await createWorkerGatewayTelemetryQueueSink(binding, blobStore).write(payload);
    const message = binding.send.mock.calls[0]![0]!;
    expect(message.origin).toBe('internal');
    const staged = JSON.parse(String(await blobStore.get(message.staging.blobKey)));
    expect(
      staged.spans.every((span: Record<string, unknown>) => !Object.hasOwn(span, 'origin')),
    ).toBe(true);
  });

  it('omits attachment bodies when externalization fails and still queues telemetry', async () => {
    const binding = queueBinding();
    const { store: blobStore } = recordingBlobStore();
    vi.spyOn(blobStore, 'put').mockRejectedValueOnce(new Error('R2 attachment write failed'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await createWorkerGatewayTelemetryQueueSink(binding, blobStore, () => 1234).write(
      gatewayTelemetryWrite('ok'),
    );

    const message = binding.send.mock.calls[0]![0]!;
    const staged = JSON.parse(String(await blobStore.get(message.staging.blobKey)));
    expect(staged.spans[0].attributes['provon.trace.request.body'].trace_attachment).toMatchObject({
      source: 'request_body',
      blobKey: '',
      truncated: true,
    });
    expect(binding.send).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('deletes the staged payload when the queue envelope exceeds its byte budget', async () => {
    const binding = queueBinding();
    const { store: blobStore } = recordingBlobStore();
    const deleteStaged = vi.spyOn(blobStore, 'delete');
    const payload = gatewayTelemetryWrite('ok');
    payload.telemetry.request.project = 'p'.repeat(PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES);

    await expect(
      createWorkerGatewayTelemetryQueueSink(binding, blobStore, () => 1234).write(payload),
    ).rejects.toThrow(/queue message.*budget/i);

    expect(binding.send).not.toHaveBeenCalled();
    expect(deleteStaged).toHaveBeenCalledOnce();
  });
});

function gatewayTelemetryWrite(output: string): GatewayTelemetrySinkWrite {
  const requestBody = 'r'.repeat(300 * 1024);
  const responseBody = 's'.repeat(300 * 1024);
  return {
    origin: 'gateway',
    organizationId: TEST_ORGANIZATION_ID,
    telemetry: {
      request: {
        id: 'req_rpc',
        traceId: 'req_rpc',
        project: TEST_PROJECT_ID,
        actorType: 'api_key',
        actorApiKeyId: 'key_rpc',
        provider: 'unified',
        upstreamProvider: 'openai',
        upstreamAuthType: 'byok',
        method: 'POST',
        path: '/chat/completions',
        upstreamUrl: 'https://api.openai.com/v1/chat/completions',
        requestModel: 'gpt-4o-mini',
        stream: false,
        bodySizeBytes: requestBody.length,
        bodyAttachment: {
          contentType: 'application/json',
          content: requestBody,
          source: 'request_body',
        },
        guardrailDecisions: [],
        guardrailMode: 'off',
      },
      response: {
        status: 200,
        responseModel: 'gpt-4o-mini',
        usage: { inputTokens: 1_000, outputTokens: 2_000 },
        bodySizeBytes: responseBody.length,
        bodyAttachment: {
          contentType: 'application/json',
          content: responseBody,
          source: 'response_body',
        },
        durationMs: 10,
        genAI: {
          outputMessages: [{ role: 'assistant', parts: [{ type: 'text', content: output }] }],
        },
      },
      startedAtMs: 1000,
      endedAtMs: 1010,
      cost: {
        input_cost_usd: 0.001,
        output_cost_usd: 0.002,
        reasoning_output_cost_usd: null,
        cache_creation_input_cost_usd: null,
        cache_read_input_cost_usd: null,
        total_cost_usd: 0.003,
        cost_details: { input: 0.001, output: 0.002 },
        model_price_id: 'override_1',
        matched_model_name: 'openai/gpt-4o-mini',
        pricing_tier_id: 'override_tier',
        pricing_tier_name: 'Project override',
        pricing_source: 'custom',
      },
    },
    attemptSpans: [
      {
        user_id: null,
        conversation_id: null,
        trace_id: 'req_rpc',
        span_id: 'attempt_1',
        parent_span_id: 'req_rpc',
        name: 'chat gpt-4o-mini',
        kind: 'CLIENT',
        start_ms: 1001,
        end_ms: 1005,
        status: 'OK',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'openai',
          'gen_ai.request.model': 'gpt-4o-mini',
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
