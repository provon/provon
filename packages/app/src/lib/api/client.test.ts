import { describe, expect, it } from 'vitest';
import { getSpan, listConversationTraces } from './traces';
import { ApiClient } from './client';
import { ApiError } from './errors';
import { listEnabledAuthProviders } from './auth';
import { updateGatewayObservability } from './gateway';
import { updateProjectConnector } from './project-connectors';
import { getProject } from './projects';

function fakeFetch(response: { ok: boolean; status?: number; body: unknown }): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(response.body), {
      status: response.status ?? (response.ok ? 200 : 500),
    })) as unknown as typeof fetch;
}

function mockClient(f: typeof fetch, projectId = 'project_1'): ApiClient {
  return new ApiClient({
    fetch: f,
    projectId,
    baseUrl: '/_workspace/v1',
  });
}

describe('workspace api helpers', () => {
  it('supports root-scoped query and JSON requests with an injected fetch', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new ApiClient({ fetch: f, projectId: 'project_1', baseUrl: '/v1' });

    await client.post(
      '/organizations',
      { name: 'Acme' },
      { callbackUrl: '/settings', ignored: undefined },
      { scope: 'root' },
    );

    expect(calls[0]?.url).toBe('/v1/organizations?callbackUrl=%2Fsettings');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(calls[0]?.init?.body).toBe('{"name":"Acme"}');
  });

  it('uses the same ApiError contract for JSON and non-JSON failures', async () => {
    const jsonClient = mockClient(
      fakeFetch({
        ok: false,
        status: 409,
        body: { error: { code: 'conflict', message: 'Already exists' } },
      }),
    );
    const textClient = mockClient(
      (async () => new Response('proxy unavailable', { status: 502 })) as typeof fetch,
    );

    await expect(jsonClient.get('/resource')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'conflict',
      message: 'Already exists',
    } satisfies Partial<ApiError>);
    await expect(textClient.get('/resource')).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
      body: 'proxy unavailable',
    } satisfies Partial<ApiError>);
  });

  it('builds root and project-scoped workspace endpoint URLs through ApiClient', async () => {
    const calls: string[] = [];
    const f = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await listEnabledAuthProviders(new ApiClient({ fetch: f, scope: 'root' }));
    await getProject(new ApiClient({ fetch: f }).withProject('project / 1'));

    expect(calls).toEqual(['/v1/auth/providers', '/v1/projects/project%20%2F%201']);
  });

  it('sends connector updates as one JSON resource', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ kind: 'github', enabled: true }), { status: 200 });
    }) as typeof fetch;

    await updateProjectConnector(new ApiClient({ fetch: f }).withProject('project_1'), 'github', {
      enabled: true,
      config: { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      secret: 'github-secret',
    });

    expect(calls[0]?.url).toBe('/v1/projects/project_1/integrations/github');
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(calls[0]?.init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({
        enabled: true,
        config: { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
        secret: 'github-secret',
      }),
    );
  });

  it('sends Gateway observability as the endpoint resource body', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ enabled: true, config: {} }), { status: 200 });
    }) as typeof fetch;

    await updateGatewayObservability(new ApiClient({ fetch: f }).withProject('project_1'), {
      traceCapture: {
        mode: 'filtered',
        filters: [{ type: 'failed_response' }],
      },
    });

    expect(calls[0]?.url).toBe('/v1/projects/project_1/gateway/observability');
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'failed_response' }],
        },
      }),
    );
  });

  it('uses project-scoped Workspace API endpoints for conversation traces', async () => {
    const calls: string[] = [];
    const f = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ traces: [], total: 0 }), { status: 200 });
    }) as unknown as typeof fetch;

    await listConversationTraces(mockClient(f, 'project_1'), 'conversation_1', {
      limit: 10,
      cursor: 'cursor_20',
    });

    expect(calls[0]).toContain(
      '/_workspace/v1/projects/project_1/conversations/conversation_1/traces',
    );
    expect(calls[0]).toContain('limit=10');
    expect(calls[0]).toContain('cursor=cursor_20');
    expect(calls[0]).not.toContain('offset=');
  });

  it('forwards cancellation signals for span detail requests', async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | null = null;
    const f = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      receivedSignal = init?.signal ?? null;
      return new Response(JSON.stringify({ trace_id: 'tr', span_id: 'sp', name: 'n' }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    await getSpan(mockClient(f, 'project_1'), 'tr', 'sp', {
      signal: controller.signal,
    });

    expect(receivedSignal).toBe(controller.signal);
  });
});
