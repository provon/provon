import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { prepareGatewayRealtimeConnectionsForRequest } from './realtime.js';

vi.mock('@provon/gateway/request/realtime', async (original) => ({
  ...(await original<typeof import('@provon/gateway/request/realtime')>()),
  resolveGatewayRealtimeConnections: vi.fn(async () => [
    {
      requestedModel: 'user-realtime-model',
      attempt: { provider: 'openai' },
    },
  ]),
}));

const ORG = 'org_test';
const PROJECT = 'proj_test';
const authResolver = new SingleTenantAuthResolver({
  organizationId: ORG,
  projectId: PROJECT,
});

function makeRequest(): Request {
  return new Request('https://gateway.test/gateway/v1/realtime', {
    method: 'POST',
    headers: {
      authorization: 'Bearer provon-test-key',
      'content-type': 'application/json',
    },
  });
}

function runtimeSnapshot(scenario: 'enforce' | 'audit' | 'off'): unknown {
  return {
    enabled: true,
    observability: { guardrails: {} },
    // Project-wide mode is gone: audit is an audit-action policy and off is
    // no enabled semantic plugin.
    plugins:
      scenario === 'off'
        ? []
        : [
            {
              id: 'provon.guard.semantic',
              enabled: true,
              config: {
                policies: [
                  {
                    id: 'realtime-block',
                    action: scenario === 'audit' ? 'audit' : 'block',
                    model: 'classifier',
                    policy: 'policy text',
                  },
                ],
              },
            },
          ],
  };
}

describe('prepareGatewayRealtimeConnectionsForRequest semantic guard', () => {
  it('refuses explicitly with a 409 when semantic enforce is configured', async () => {
    const response = await prepareGatewayRealtimeConnectionsForRequest({
      opts: {
        authResolver,
        projectRuntimeResolver: async () => runtimeSnapshot('enforce') as never,
        upstreamResolver: vi.fn(() => ({
          provider: 'openai',
          apiKey: 'sk',
          baseUrl: 'https://x.test',
        })),
      } as never,
      authResolver,
      path: '/realtime',
      request: makeRequest(),
    });

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(409);
    await expect((response as Response).json()).resolves.toMatchObject({
      error: { code: 'PROVON_GATEWAY_GUARD_TRIGGERED' },
    });
  });

  it('does not block realtime traffic under audit-action or disabled semantic policies', async () => {
    for (const scenario of ['audit', 'off'] as const) {
      const response = await prepareGatewayRealtimeConnectionsForRequest({
        opts: {
          authResolver,
          projectRuntimeResolver: async () => runtimeSnapshot(scenario) as never,
          upstreamResolver: vi.fn(() => null),
        } as never,
        authResolver,
        path: '/realtime',
        request: makeRequest(),
      });

      // The semantic guardrail must not short-circuit; whatever happens next
      // (routing failure with no upstream) is acceptable, but it must not be
      // the semantic unprotectable 409.
      if (response instanceof Response) {
        expect(response.status).not.toBe(409);
      }
    }
  });
});
