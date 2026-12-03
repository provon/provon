import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { resolveGatewayRequest } from '@provon/gateway/routing/resolve';
import { createGatewayRoutingPlugin } from './routing.js';
vi.mock('@provon/gateway/routing/resolve', () => ({ resolveGatewayRequest: vi.fn() }));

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

describe('createGatewayRoutingPlugin', () => {
  it('assigns resolved attempts and forwards runtime hints', async () => {
    const attempts = [{ provider: 'openai' }] as never;
    vi.mocked(resolveGatewayRequest).mockResolvedValue({ attempts } as never);
    const ctx = makePluginContext({ runtimeHints: { budgetHeadroom: 10 } });
    await createGatewayRoutingPlugin(makePluginInput()).phases.route!(ctx);
    expect(ctx.attempts).toBe(attempts);
    expect(resolveGatewayRequest).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeHints: ctx.runtimeHints, parsedRequest: ctx.parsedRequest }),
    );
  });
  it('responds 404 without owning business reservation cleanup', async () => {
    vi.mocked(resolveGatewayRequest).mockResolvedValue({ attempts: [] } as never);
    const result =
      await createGatewayRoutingPlugin(makePluginInput()).phases.route!(makePluginContext());
    expect(result).toMatchObject({ kind: 'respond', response: { status: 404 } });
  });
});
