import { describe, expect, it } from 'vitest';
import type { ApiClient } from '$lib/api/client';
import { loadMcpDetailData, loadMcpPanelData, type McpPanelProject } from './mcp-panel-data';

const project: McpPanelProject = {
  id: 'project_1',
  slug: 'acme',
  name: 'Acme',
  role: 'OWNER',
};

const fixtures = {
  servers: { servers: [{ id: 'mcp_srv_1', displayName: 'Upstream' }] },
  tools: {
    tools: [
      {
        id: 'hosted:web_search',
        origin: 'hosted',
        serverId: null,
        normalizedToolName: 'web_search',
        title: 'Web search',
        description: '',
        publishState: 'published',
        connection: null,
        availability: { state: 'available' },
      },
    ],
  },
  settings: {
    settings: { projectId: 'project_1', enabled: true, createdAt: 1, updatedAt: 1 },
  },
  policies: {
    policies: [
      {
        id: 'mcpl_1',
        projectId: 'project_1',
        effect: 'allow',
        priority: 100,
        principal: { kind: 'api_key', ref: 'key_1' },
        serverIds: null,
        toolNames: null,
        actions: ['read', 'invoke'],
        createdBy: null,
      },
    ],
  },
  credentials: { credentials: [] },
  serverTools: { tools: [] },
};

function clientWith(read: (path: string) => unknown): ApiClient {
  return {
    get: async (path: string) => read(path),
  } as unknown as ApiClient;
}

function fixtureClient(overrides: Record<string, () => unknown> = {}): ApiClient {
  return clientWith((path) => {
    const override = overrides[path];
    if (override) return override();
    if (path === '/mcp/servers') return fixtures.servers;
    if (path === '/mcp/tools') return fixtures.tools;
    if (path === '/mcp/settings') return fixtures.settings;
    if (path === '/mcp/policies') return fixtures.policies;
    if (path.endsWith('/credentials')) return fixtures.credentials;
    if (path.endsWith('/tools')) return fixtures.serverTools;
    throw new Error(`Unexpected path: ${path}`);
  });
}

describe('MCP panel data', () => {
  it('loads servers, the tool catalog, gateway settings, and access policies', async () => {
    const data = await loadMcpPanelData(fixtureClient(), project);

    expect(data.projectSlug).toBe('acme');
    expect(data.project).toEqual(project);
    expect(data.servers).toHaveLength(1);
    expect(data.tools).toHaveLength(1);
    expect(data.tools[0]?.normalizedToolName).toBe('web_search');
    expect(data.gatewaySettings.enabled).toBe(true);
    expect(data.policies.error).toBeNull();
    expect(data.policies.items).toHaveLength(1);
  });

  it('degrades a failed policy read instead of hiding servers', async () => {
    const data = await loadMcpPanelData(
      fixtureClient({
        '/mcp/policies': () => {
          throw new Error('policy store offline');
        },
      }),
      project,
    );

    expect(data.servers).toHaveLength(1);
    expect(data.policies.items).toEqual([]);
    expect(data.policies.error).toBe('policy store offline');
  });

  it('loads built-in MCP details with only the tools it owns', async () => {
    const data = await loadMcpDetailData(fixtureClient(), project, 'duckduckgo');

    expect(data?.kind).toBe('built_in');
    if (data?.kind !== 'built_in') return;
    expect(data.mcp.id).toBe('duckduckgo');
    expect(data.tools.map((tool) => tool.normalizedToolName)).toEqual(['web_search']);
    expect(data.policies).toHaveLength(1);
  });

  it('loads connection details with credentials, tools, and policies', async () => {
    const data = await loadMcpDetailData(fixtureClient(), project, 'mcp_srv_1');

    expect(data?.kind).toBe('connection');
    if (data?.kind !== 'connection') return;
    expect(data.server.id).toBe('mcp_srv_1');
    expect(data.credentials).toEqual([]);
    expect(data.tools).toEqual([]);
    expect(data.policies).toHaveLength(1);
  });

  it('returns null when the requested connection no longer exists', async () => {
    const data = await loadMcpDetailData(fixtureClient(), project, 'missing');
    expect(data).toBeNull();
  });
});
