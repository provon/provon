import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { createGatewayResponseTransformPlugin } from './response-transform.js';
import { GATEWAY_PLUGIN_STATE } from './state.js';
import type { GatewayResponseTelemetryState } from './telemetry.js';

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

describe('createGatewayResponseTransformPlugin', () => {
  it('does not replace pre-execution responses', async () => {
    const response = new Response('cache hit');
    const ctx = makePluginContext({ response });
    await createGatewayResponseTransformPlugin(makePluginInput()).phases.response_transform!(ctx);
    expect(ctx.response).toBe(response);
    expect(ctx.state.has(GATEWAY_PLUGIN_STATE.responseTelemetry)).toBe(false);
  });
  it('preserves the client response and publishes a consistent telemetry summary without eagerly loading prices', async () => {
    const response = new Response('{"ok":true}', {
      headers: { 'x-provon-request-id': 'req-plugin' },
    });
    const ctx = makePluginContext({
      response,
      requestBodyText: '{"model":"gpt-4o","messages":[]}',
      request: new Request('https://gateway.test/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      execution: {
        response,
        attempt: { provider: 'openai', authType: 'byok', upstream: {} },
        upstreamUrl: 'https://openai.test/v1/chat/completions',
        responseShape: 'openai',
        attemptSpans: [],
      } as never,
    });
    await createGatewayResponseTransformPlugin(makePluginInput()).phases.response_transform!(ctx);
    expect(ctx.response!.headers.get('x-provon-request-id')).toBe('req-plugin');
    expect(ctx.response!.headers.has('content-length')).toBe(false);
    expect(await ctx.response!.text()).toBe('{"ok":true}');
    const telemetry = ctx.state.get(
      GATEWAY_PLUGIN_STATE.responseTelemetry,
    ) as GatewayResponseTelemetryState;
    expect(telemetry.requestSummary).toMatchObject({
      requestModel: 'gpt-4o',
      upstreamAuthType: 'byok',
      bodyAttachment: null,
      guardrailMode: 'off',
    });
    expect(telemetry.usageReservations).toEqual([]);
    expect(ctx.state.has(GATEWAY_PLUGIN_STATE.modelPricing)).toBe(false);
  });
});
