import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpServerRecord } from '@provon/mcp/servers';
import { callWorkerOpenApiTool, isBlockedUpstreamHost } from './openapi-executor.js';

const server: McpServerRecord = {
  id: 'server_1',
  organizationId: 'org_1',
  projectId: 'project_1',
  displayName: 'REST',
  sourceKind: 'openapi',
  baseUrl: 'https://api.example.com',
  openapiSpec: null,
  enabled: true,
  connectionStatus: 'reachable',
  authStatus: 'active',
  lastPingAt: 0,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(handler: (input: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    calls.push({ url: input, init });
    return handler(input, init);
  });
  return calls;
}

describe('isBlockedUpstreamHost', () => {
  it('blocks metadata, loopback and private ranges by default', () => {
    for (const h of [
      'metadata',
      '169.254.169.254',
      'localhost',
      '127.0.0.5',
      '10.0.0.1',
      '192.168.1.4',
      '172.16.4.4',
      '::1',
    ]) {
      expect(isBlockedUpstreamHost(h, false)).toBe(true);
    }
  });

  it('allows loopback only when the test flag is set', () => {
    expect(isBlockedUpstreamHost('127.0.0.1', false)).toBe(true);
    expect(isBlockedUpstreamHost('127.0.0.1', true)).toBe(false);
    expect(isBlockedUpstreamHost('api.example.com', false)).toBe(false);
  });
});

describe('callWorkerOpenApiTool', () => {
  it('blocks private-network upstreams before any fetch', async () => {
    const calls = stubFetch(() => new Response('{}', { status: 200 }));
    const result = await callWorkerOpenApiTool(
      { ...server, baseUrl: 'http://169.254.169.254/latest/meta-data' },
      null,
      'GET',
      '/',
      {},
    );
    expect(calls).toHaveLength(0);
    expect(result.isError).toBe(true);
  });

  it('injects the sealed credential server-side and never forwards inbound headers', async () => {
    const calls = stubFetch(() => new Response('{"ok":true}', { status: 200 }));
    const result = await callWorkerOpenApiTool(
      server,
      {
        headerName: 'Authorization',
        headerValue: 'Bearer top-secret-token',
        credentialIdentity: 'cred:1',
      },
      'GET',
      '/users',
      { limit: 5 },
    );
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.init.headers).toMatchObject({ Authorization: 'Bearer top-secret-token' });
    expect(call.url).toBe('https://api.example.com/users?limit=5');
    expect(call.init.redirect).toBe('error');
    expect(result.isError).toBe(false);
  });

  it('substitutes path parameters from args', async () => {
    const calls = stubFetch(() => new Response('{}', { status: 200 }));
    await callWorkerOpenApiTool(server, null, 'GET', '/users/{id}', { id: 'a b' });
    expect(calls[0].url).toBe('https://api.example.com/users/a%20b');
  });

  it('posts the remaining args as a JSON body for write methods', async () => {
    const calls = stubFetch(() => new Response('{}', { status: 201 }));
    await callWorkerOpenApiTool(server, null, 'POST', '/users', { name: 'ada', role: 'admin' });
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe(JSON.stringify({ name: 'ada', role: 'admin' }));
  });

  it('bounds the response size', async () => {
    stubFetch(() => new Response('x'.repeat(1_000_001), { status: 200 }));
    const result = await callWorkerOpenApiTool(server, null, 'GET', '/big', {});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('size limit');
  });

  it('marks non-2xx as an error with an upstream code', async () => {
    stubFetch(() => new Response('nope', { status: 403 }));
    const result = await callWorkerOpenApiTool(server, null, 'GET', '/secure', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32003);
  });
});
