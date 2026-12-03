import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { resolveCheckerContextWindow } from './checker-model.js';
const modelReference = 'provon/classifier';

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

describe('resolveCheckerContextWindow', () => {
  it('resolves a model binding once for both request directions', async () => {
    const projectRuntimeResolver = vi.fn(async () => ({
      targets: [
        {
          modelBindings: [
            { enabled: true, gatewayModelId: 'provon/classifier', contextWindow: 128000 },
          ],
        },
      ],
    }));
    const input = makePluginInput({
      opts: {
        upstreamResolver: () => null,
        projectRuntimeResolver: projectRuntimeResolver as never,
      },
    });
    const ctx = makePluginContext();
    expect(await resolveCheckerContextWindow(input, ctx, modelReference)).toBe(128000);
    expect(await resolveCheckerContextWindow(input, ctx, modelReference)).toBe(128000);
    expect(projectRuntimeResolver).toHaveBeenCalledOnce();
  });

  it('keeps context windows isolated between checker models', async () => {
    const resolver = vi.fn(async () => ({
      targets: [
        {
          modelBindings: [
            { enabled: true, gatewayModelId: 'small', contextWindow: 8000 },
            { enabled: true, gatewayModelId: 'large', contextWindow: 128000 },
          ],
        },
      ],
    }));
    const input = makePluginInput({
      opts: { upstreamResolver: () => null, projectRuntimeResolver: resolver as never },
    });
    const ctx = makePluginContext();
    expect(await resolveCheckerContextWindow(input, ctx, 'small')).toBe(8000);
    expect(await resolveCheckerContextWindow(input, ctx, 'large')).toBe(128000);
    expect(await resolveCheckerContextWindow(input, ctx, 'small')).toBe(8000);
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it('caches an unavailable model window as null', async () => {
    const projectRuntimeResolver = vi.fn(async () => {
      throw new Error('unavailable');
    });
    const input = makePluginInput({
      opts: { upstreamResolver: () => null, projectRuntimeResolver },
    });
    const ctx = makePluginContext();
    expect(await resolveCheckerContextWindow(input, ctx, modelReference)).toBeNull();
    expect(await resolveCheckerContextWindow(input, ctx, modelReference)).toBeNull();
    expect(projectRuntimeResolver).toHaveBeenCalledOnce();
  });
});
