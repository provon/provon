import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayAttempt, GatewayAttemptResult } from '@provon/gateway/attempt/types';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from './service-dependencies.js';
import { executeGatewayAttempts } from './attempt-execution.js';
import type { HandleGatewayRequestInput } from './dependencies.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makeAttempt(provider = 'openai'): GatewayAttempt {
  return {
    index: 0,
    source: 'route',
    authType: 'byok',
    provider,
    upstream: { provider, apiKey: 'test-key', authType: 'byok' },
    requestedModel: null,
    gatewayModel: null,
    upstreamModel: null,
    path: '/chat/completions',
    priority: 0,
    circuitKey: `${provider}:byok`,
  };
}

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

describe('executeGatewayAttempts', () => {
  it('forwards the pipeline and absolute deadline to the executor', async () => {
    const execution: GatewayAttemptResult = {
      response: new Response('ok', {
        headers: { server: 'openresty', 'x-request-id': 'upstream-req' },
      }),
      attempt: makeAttempt(),
      upstreamUrl: 'https://upstream.test/chat/completions',
      responseShape: 'openai',
      attemptSpans: [],
    };
    const executor = new GatewayAttemptExecutor();
    const execute = vi.spyOn(executor, 'execute').mockResolvedValue(execution);
    const input = {
      ...makePluginInput({ executor }),
      opts: {
        upstreamResolver: () => null,
        resolveRequestContext: async () => makePluginContext().requestContext!,
        listModels: () => ({ object: 'list', data: [] }),
      },
    } satisfies HandleGatewayRequestInput;
    const ctx = makePluginContext({ requestBodyText: '{"model":"gpt-4o","messages":[]}' });
    await executeGatewayAttempts(input, ctx, []);
    expect(ctx.execution).toMatchObject({
      attempt: execution.attempt,
      upstreamUrl: execution.upstreamUrl,
      responseShape: execution.responseShape,
      attemptSpans: execution.attemptSpans,
    });
    expect(ctx.execution?.response.headers.get('server')).toBeNull();
    expect(ctx.execution?.response.headers.get('x-request-id')).toBe('upstream-req');
    await expect(ctx.execution?.response.text()).resolves.toBe('ok');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        pipelineContext: ctx,
        attemptPlugins: [],
        deadlineMs: 61000,
        clientSignal: ctx.request.signal,
      }),
    );
  });
  it('rejects execution without a resolved identity', async () => {
    const ctx = makePluginContext({ requestContext: undefined });
    await expect(executeGatewayAttempts({} as HandleGatewayRequestInput, ctx, [])).rejects.toThrow(
      'request context',
    );
  });
});
