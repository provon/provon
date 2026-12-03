import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import type { ModelPricingStore } from '@provon/model-pricing/types';
import { gatewayPricingModels } from './model-pricing.js';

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

describe('gatewayPricingModels', () => {
  it('caches missing prices per request and per store/project until TTL expiry', async () => {
    const list = vi.fn(async () => []);
    const store = { list } as unknown as ModelPricingStore;
    const input = makePluginInput({
      opts: { upstreamResolver: () => null, modelPricingStore: store },
    });
    const ctx = makePluginContext();
    expect(await gatewayPricingModels(input, ctx)).toBeUndefined();
    await gatewayPricingModels(input, ctx);
    await gatewayPricingModels(input, makePluginContext({ startedAtMs: 30999 }));
    expect(list).toHaveBeenCalledOnce();
    await gatewayPricingModels(input, makePluginContext({ startedAtMs: 31000 }));
    expect(list).toHaveBeenCalledTimes(2);
  });
  it('does not share project cache between store instances', async () => {
    const firstList = vi.fn(async () => []);
    const secondList = vi.fn(async () => []);
    for (const list of [firstList, secondList]) {
      const input = makePluginInput({
        opts: {
          upstreamResolver: () => null,
          modelPricingStore: { list } as unknown as ModelPricingStore,
        },
      });
      await gatewayPricingModels(input, makePluginContext());
    }
    expect(firstList).toHaveBeenCalledOnce();
    expect(secondList).toHaveBeenCalledOnce();
  });
});
