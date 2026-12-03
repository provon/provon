import { describe, expect, it } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { resolveGatewayRealtimeConnections, GatewayRealtimeError } from './realtime.js';

const TEST_PROJECT = { organizationId: 'org_test', projectId: 'project_test' };

describe('gateway realtime resolution', () => {
  it('prepares OpenAI Realtime WebSocket upstreams from the query model', async () => {
    const requestContext = await new SingleTenantAuthResolver(TEST_PROJECT).resolve(
      new Request('https://provon.test/gateway/v1/realtime?model=openai/gpt-realtime', {
        headers: {
          authorization: 'Bearer provon',
          cookie: 'session=secret',
          'x-openai-agents-sdk': 'provon-test',
        },
      }),
    );
    if (requestContext instanceof Response) throw new Error('request context failed');

    const connections = await resolveGatewayRealtimeConnections({
      requestContext,
      request: new Request('https://provon.test/gateway/v1/realtime?model=openai/gpt-realtime', {
        headers: {
          authorization: 'Bearer provon',
          cookie: 'session=secret',
          'x-openai-agents-sdk': 'provon-test',
        },
      }),
      path: '/realtime',
      upstreamResolver: () => ({
        provider: 'openai',
        apiKey: 'sk-upstream',
        authType: 'byok',
      }),
    });

    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      model: 'gpt-realtime',
      requestedModel: 'openai/gpt-realtime',
      httpUrl: 'https://api.openai.com/v1/realtime?model=gpt-realtime',
      websocketUrl: 'wss://api.openai.com/v1/realtime?model=gpt-realtime',
    });
    expect(connections[0]?.headers.get('authorization')).toBe('Bearer sk-upstream');
    expect(connections[0]?.headers.get('cookie')).toBeNull();
    expect(connections[0]?.headers.get('x-openai-agents-sdk')).toBe('provon-test');
  });

  it('rejects Realtime WebSocket requests without a model query parameter', async () => {
    const requestContext = await new SingleTenantAuthResolver(TEST_PROJECT).resolve(
      new Request('https://provon.test/gateway/v1/realtime', {
        headers: { authorization: 'Bearer provon' },
      }),
    );
    if (requestContext instanceof Response) throw new Error('request context failed');

    await expect(
      resolveGatewayRealtimeConnections({
        requestContext,
        request: new Request('https://provon.test/gateway/v1/realtime', {
          headers: { authorization: 'Bearer provon' },
        }),
        path: '/realtime',
        upstreamResolver: () => null,
      }),
    ).rejects.toMatchObject({
      code: 'REALTIME_MODEL_REQUIRED',
      status: 400,
    } satisfies Partial<GatewayRealtimeError>);
  });
});
