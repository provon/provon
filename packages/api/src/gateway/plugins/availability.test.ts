import { describe, expect, it } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import { createAvailabilityPlugin } from './availability.js';

const TEST_ORG_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

function makeRuntimeSnapshot(
  overrides: Partial<GatewayProjectRuntimeSnapshot> = {},
): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: TEST_ORG_ID,
    projectId: TEST_PROJECT_ID,
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: null,
    ...overrides,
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

describe('createAvailabilityPlugin', () => {
  it('rejects paused projects with the existing error response', async () => {
    const ctx = makePluginContext({ runtimeSnapshot: makeRuntimeSnapshot({ enabled: false }) });
    const result = await createAvailabilityPlugin().phases.preflight!(ctx);
    expect(result).toMatchObject({ kind: 'respond', response: { status: 503 } });
    if (result?.kind === 'respond')
      expect(await result.response.json()).toMatchObject({ error: { code: 'GATEWAY_PAUSED' } });
  });
  it('allows requests without a paused snapshot', async () => {
    expect(await createAvailabilityPlugin().phases.preflight!(makePluginContext())).toBeUndefined();
  });
});
