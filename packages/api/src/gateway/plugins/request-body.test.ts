import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { createRequestBodyPlugin, readGatewayRequestBody } from './request-body.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makePluginContext(
  overrides: Partial<GatewayPipelineContext> = {},
): GatewayPipelineContext {
  return {
    request: new Request('https://gateway.test/chat/completions'),
    path: '/chat/completions',
    requestId: 'req-plugin',
    startedAtMs: 1000,
    requestBodyText: '',
    attempts: [],
    state: new Map<string, unknown>(),
    requestContext: {
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'key-plugin',
        apiKeyCapabilities: ['gateway:invoke'],
        apiKeyScope: { type: 'project', orgId: TEST_ORG_ID, projectId: TEST_PROJECT_ID },
        accessState: 'active',
      },
    },
    ...overrides,
  };
}

function makePluginInput(
  overrides: Partial<GatewayServiceRequestInput> = {},
): GatewayServiceRequestInput {
  return {
    opts: { upstreamResolver: () => null },
    authResolver: { resolve: async () => makePluginContext().requestContext! },
    executor: new GatewayAttemptExecutor(),
    now: () => 1000,
    generateRequestId: () => 'req-plugin',
    maxBodyBytes: 1024,
    maxJsonBodyBytes: 512,
    maxResponseCaptureBytes: 1024,
    gatewayRequestTimeoutMs: 60000,
    previewBytes: 256,
    runBackgroundTask: () => undefined,
    path: '/chat/completions',
    request: new Request('https://gateway.test/chat/completions'),
    ...overrides,
  };
}

describe('createRequestBodyPlugin', () => {
  it('reads once during authentication and releases the original stream lock', async () => {
    const request = new Request('https://gateway.test', {
      method: 'POST',
      body: '{"model":"test"}',
    });
    const ctx = makePluginContext({ request });
    await readGatewayRequestBody(ctx, 100);
    expect(request.body?.locked).toBe(false);
    const bytes = ctx.requestBodyBytes;
    await createRequestBodyPlugin(makePluginInput()).phases.preflight!(ctx);
    expect(ctx.requestBodyBytes).toBe(bytes);
    expect(ctx.parsedRequest?.body?.model).toBe('test');
  });
  it('assigns text, bytes, and parsed request together', async () => {
    const text = JSON.stringify({ model: 'gpt-4o', messages: [] });
    const request = new Request('https://gateway.test/chat/completions', {
      method: 'POST',
      body: text,
      headers: { 'content-type': 'application/json' },
    });
    const ctx = makePluginContext({ request });
    await createRequestBodyPlugin(makePluginInput()).phases.preflight!(ctx);
    expect(ctx.requestBodyText).toBe(text);
    expect(new TextDecoder().decode(ctx.requestBodyBytes)).toBe(text);
    expect(ctx.parsedRequest?.body).toMatchObject({ model: 'gpt-4o' });
  });
  it('uses the JSON body limit for textual content', async () => {
    const request = new Request('https://gateway.test/chat/completions', {
      method: 'POST',
      body: 'x'.repeat(20),
      headers: { 'content-type': 'application/json' },
    });
    const ctx = makePluginContext({ request });
    const result = await createRequestBodyPlugin(
      makePluginInput({ maxJsonBodyBytes: 10, maxBodyBytes: 30 }),
    ).phases.preflight!(ctx);
    expect(result).toMatchObject({ kind: 'respond', response: { status: 413 } });
    expect(ctx.parsedRequest).toBeUndefined();
  });
  it('uses the binary body limit and does not decode binary payloads', async () => {
    const request = new Request('https://gateway.test/chat/completions', {
      method: 'POST',
      body: new Uint8Array(20),
      headers: { 'content-type': 'application/octet-stream' },
    });
    const ctx = makePluginContext({ request });
    await createRequestBodyPlugin(makePluginInput({ maxJsonBodyBytes: 10, maxBodyBytes: 30 }))
      .phases.preflight!(ctx);
    expect(ctx.requestBodyBytes).toHaveLength(20);
    expect(ctx.requestBodyText).toBe('');
  });
  it('rejects chat completions without a non-empty messages array', async () => {
    const request = new Request('https://gateway.test/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
      headers: { 'content-type': 'application/json' },
    });
    const ctx = makePluginContext({ request, path: '/v1/chat/completions' });
    const result = await createRequestBodyPlugin(makePluginInput()).phases.preflight!(ctx);
    expect(result).toMatchObject({ kind: 'respond' });
    const response = (result as { response: Response }).response;
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        message: 'messages must be a non-empty array',
        type: 'invalid_request_error',
        param: 'messages',
        code: 'invalid_request_error',
      },
    });
  });
});
