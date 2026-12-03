import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { UnauthorizedError } from '@provon/auth/resolver';
import { createRequestContextPlugin } from './request-context.js';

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

describe('createRequestContextPlugin', () => {
  it('resolves and assigns the authorized caller with the background runner', async () => {
    const caller = makePluginContext().requestContext!;
    const resolve = vi.fn(async () => caller);
    const input = makePluginInput({ authResolver: { resolve } });
    const ctx = makePluginContext({ requestContext: undefined });
    await createRequestContextPlugin(input).phases.request_context!(ctx);
    expect(ctx.requestContext).toBe(caller);
    expect(resolve).toHaveBeenCalledWith(ctx.request, undefined, input.runBackgroundTask);
  });
  it('preserves authentication failures as 401', async () => {
    const input = makePluginInput({
      authResolver: {
        resolve: async () => {
          throw new UnauthorizedError('no caller');
        },
      },
    });
    const result =
      await createRequestContextPlugin(input).phases.request_context!(makePluginContext());
    expect(result).toMatchObject({ kind: 'respond', response: { status: 401 } });
  });
  it('rejects a key missing gateway invoke capability', async () => {
    const caller = makePluginContext().requestContext!;
    if (caller.actor.type === 'api_key') caller.actor.apiKeyCapabilities = [];
    const input = makePluginInput({ authResolver: { resolve: async () => caller } });
    const result =
      await createRequestContextPlugin(input).phases.request_context!(makePluginContext());
    expect(result).toMatchObject({ kind: 'respond', response: { status: 403 } });
  });
});
