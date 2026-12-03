import type { RequestContext } from '@provon/auth/request-context';
import type { AuthResolver } from '@provon/auth/resolver';
import { describe, expect, it, vi } from 'vitest';
import { createMcpProxyRoutes, requireMcpProxyId } from './routes.js';
import type { McpToolGateway, McpToolInvocationScope, McpToolListFilter } from '../tool-gateway.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

class ProjectApiKeyResolver implements AuthResolver {
  readonly requestedProjectIds: Array<string | undefined> = [];

  async resolve(_request: Request, requestedProjectId?: string): Promise<RequestContext> {
    this.requestedProjectIds.push(requestedProjectId);
    return {
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'api_key_test',
        apiKeyCapabilities: ['mcp:invoke'],
        apiKeyScope: {
          type: 'project',
          orgId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
        },
        accessState: 'active',
      },
    };
  }
}

interface FakeGateway {
  gateway: McpToolGateway;
  scope: ReturnType<typeof vi.fn>;
  listTools: ReturnType<typeof vi.fn>;
  describeTool: ReturnType<typeof vi.fn>;
  invokeTool: ReturnType<typeof vi.fn>;
  isEnabled: ReturnType<typeof vi.fn>;
}

function fakeGateway(enabled: boolean = true): FakeGateway {
  const listTools = vi.fn(async () => []);
  const describeTool = vi.fn(async () => null);
  const invokeTool = vi.fn(async () => ({ content: [], isError: false }));
  const isEnabled = vi.fn(async () => enabled);
  const scope = vi.fn(
    (): McpToolInvocationScope => ({
      isEnabled,
      listTools,
      describeTool,
      invokeTool,
    }),
  );
  return { gateway: { scope }, scope, listTools, describeTool, invokeTool, isEnabled };
}

const HOST_HEADERS: Record<string, string> = {
  host: 'mcp.test',
  accept: 'application/json, text/event-stream',
};

async function initialize(app: ReturnType<typeof createMcpProxyRoutes>, mcpId: string) {
  return app.request(`https://mcp.test/mcp/v1?mcp=${mcpId}`, {
    method: 'POST',
    headers: { ...HOST_HEADERS, 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'provon-test', version: '1.0.0' },
      },
    }),
  });
}

describe('MCP streamable-HTTP ingress selection', () => {
  it('requires one stable MCP id', () => {
    const missing = requireMcpProxyId(new Request('https://mcp.test/mcp/v1'));
    expect(missing).toBeInstanceOf(Response);
    expect(requireMcpProxyId(new Request('https://mcp.test/mcp/v1?mcp=duckduckgo'))).toBe(
      'duckduckgo',
    );
  });

  it('narrows the catalog read to the addressed federation server', async () => {
    const fake = fakeGateway();
    const app = createMcpProxyRoutes({
      authResolver: new ProjectApiKeyResolver(),
      toolGateway: fake.gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await initialize(app, 'mcp_srv_weather');
    expect(res.status).toBe(200);
    const filter = fake.listTools.mock.calls[0]?.[0] as McpToolListFilter;
    expect(filter).toEqual({ kind: 'federationServer', serverId: 'mcp_srv_weather' });
  });

  it('narrows the catalog read to the built-in hosted tool set', async () => {
    const fake = fakeGateway();
    const app = createMcpProxyRoutes({
      authResolver: new ProjectApiKeyResolver(),
      toolGateway: fake.gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await initialize(app, 'duckduckgo');
    expect(res.status).toBe(200);
    const filter = fake.listTools.mock.calls[0]?.[0] as McpToolListFilter;
    expect(filter.kind).toBe('hosted');
    expect(filter.kind === 'hosted' && [...filter.names]).toEqual(['web_search']);
  });

  it('resolves authentication once and opens one scope per request', async () => {
    const auth = new ProjectApiKeyResolver();
    const fake = fakeGateway();
    const app = createMcpProxyRoutes({
      authResolver: auth,
      toolGateway: fake.gateway,
      allowedHosts: ['mcp.test'],
    });

    await initialize(app, 'duckduckgo');
    expect(auth.requestedProjectIds).toEqual([undefined]);
    expect(fake.scope).toHaveBeenCalledTimes(1);
  });

  it('registers only the addressed tool on tools/call', async () => {
    const fake = fakeGateway();
    fake.describeTool.mockResolvedValue({
      id: 'tool_1',
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      serverId: 'mcp_srv_weather',
      source: 'federation',
      normalizedToolName: 'get_weather',
      title: 'get_weather',
      description: '',
      inputSchema: { type: 'object' },
      publishState: 'published',
      catalogVersion: 1,
      lastSyncedAt: null,
    });
    const app = createMcpProxyRoutes({
      authResolver: new ProjectApiKeyResolver(),
      toolGateway: fake.gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await app.request('https://mcp.test/mcp/v1?mcp=mcp_srv_weather', {
      method: 'POST',
      headers: { ...HOST_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_weather', arguments: { city: 'BJ' } },
      }),
    });

    expect(res.status).toBe(200);
    expect(fake.listTools).not.toHaveBeenCalled();
    expect(fake.describeTool).toHaveBeenCalledWith('get_weather');
    expect(fake.invokeTool).toHaveBeenCalledWith('get_weather', { city: 'BJ' });
  });
});

describe('MCP streamable-HTTP ingress authentication', () => {
  it('derives the project from the API key without a project header', async () => {
    const auth = new ProjectApiKeyResolver();
    const app = createMcpProxyRoutes({
      authResolver: auth,
      toolGateway: fakeGateway().gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await app.request('https://mcp.test/mcp/v1?mcp=duckduckgo', {
      method: 'GET',
      headers: HOST_HEADERS,
    });

    expect(res.status).not.toBe(400);
    expect(auth.requestedProjectIds).toEqual([undefined]);
  });

  it('rejects a request with no MCP id before authentication', async () => {
    const auth = new ProjectApiKeyResolver();
    const app = createMcpProxyRoutes({
      authResolver: auth,
      toolGateway: fakeGateway().gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await app.request('https://mcp.test/mcp/v1', {
      method: 'GET',
      headers: HOST_HEADERS,
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('MCP_ID_REQUIRED');
    expect(auth.requestedProjectIds).toEqual([]);
  });
});

describe('MCP streamable-HTTP ingress gateway pause', () => {
  it('refuses every request with 503 when the project gateway is paused', async () => {
    const auth = new ProjectApiKeyResolver();
    const fake = fakeGateway(false);
    const app = createMcpProxyRoutes({
      authResolver: auth,
      toolGateway: fake.gateway,
      allowedHosts: ['mcp.test'],
    });

    const res = await app.request('https://mcp.test/mcp/v1?mcp=duckduckgo', {
      method: 'POST',
      headers: { ...HOST_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });

    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe('MCP_PAUSED');
    expect(fake.listTools).not.toHaveBeenCalled();
  });
});
