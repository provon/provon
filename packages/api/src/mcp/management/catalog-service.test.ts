import { describe, expect, it } from 'vitest';
import { createMcpManagementService } from './service.js';
import type { McpStores } from '../mcp-stores.js';
import type {
  McpServerRecord as MetaServerRecord,
  McpToolRecord as MetaToolRecord,
} from '@provon/meta-store/mcp/records';
import { WEB_SEARCH_TOOL } from '@provon/mcp/hosted';

function persistedTool(overrides: Partial<MetaToolRecord> = {}): MetaToolRecord {
  return {
    id: 'mcp_tool_1',
    organizationId: 'org_1',
    projectId: 'project_1',
    serverId: 'mcp_srv_1',
    source: 'federation',
    normalizedToolName: 'list_orders',
    title: 'List orders',
    description: 'List orders',
    inputSchema: { type: 'object' },
    httpMethod: 'GET',
    httpPath: '/orders',
    publishState: 'published',
    catalogVersion: 7,
    lastSyncedAt: 100,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

function persistedServer(overrides: Partial<MetaServerRecord> = {}): MetaServerRecord {
  return {
    id: 'mcp_srv_1',
    organizationId: 'org_1',
    projectId: 'project_1',
    displayName: 'Orders API',
    sourceKind: 'openapi',
    baseUrl: 'https://api.example.test',
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'reachable',
    lastPingAt: 100,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

function serviceWith(stores: Partial<McpStores>) {
  return createMcpManagementService({
    stores: stores as McpStores,
    projectOrganizations: { resolveOrganizationId: async () => 'org_1' },
  });
}

describe('MCP project tool catalog', () => {
  it('merges code-defined hosted tools with persisted federation tools', async () => {
    const catalog = await serviceWith({
      catalogStore: {
        listTools: async () => [persistedTool()],
        getCatalogVersion: async () => 7,
      } as never,
      serverStore: {
        listServers: async () => [persistedServer()],
      } as never,
    }).listProjectCatalogTools('project_1');

    expect(catalog.catalogVersion).toBe(7);
    const names = catalog.tools.map((t) => t.normalizedToolName);
    // The federation row plus every code-defined hosted tool.
    expect(names).toContain('list_orders');
    expect(names).toContain(WEB_SEARCH_TOOL.name);

    const federated = catalog.tools.find((t) => t.origin === 'federation');
    expect(federated?.connection).toMatchObject({
      serverId: 'mcp_srv_1',
      displayName: 'Orders API',
      sourceKind: 'openapi',
    });
    expect(federated?.serverId).toBe('mcp_srv_1');

    const hosted = catalog.tools.find(
      (t) => t.origin === 'hosted' && t.normalizedToolName === WEB_SEARCH_TOOL.name,
    );
    expect(hosted?.id).toBe(`hosted:${WEB_SEARCH_TOOL.name}`);
    expect(hosted?.serverId).toBeNull();
    expect(hosted?.connection).toBeNull();
    // Hosted catalog rows never leak the upstream endpoint.
    expect(JSON.stringify(catalog.tools)).not.toContain('api.example.test');
  });

  it('keeps code descriptors authoritative over persisted hosted or federation collisions', async () => {
    const catalog = await serviceWith({
      catalogStore: {
        listTools: async () => [
          persistedTool({
            id: 'mcp_tool_hosted',
            serverId: null,
            source: 'hosted',
            normalizedToolName: WEB_SEARCH_TOOL.name,
            title: 'Stored web search',
          }),
          persistedTool({
            id: 'mcp_tool_collision',
            normalizedToolName: WEB_SEARCH_TOOL.name,
            title: 'Federated web search',
          }),
        ],
        getCatalogVersion: async () => 2,
      } as never,
      serverStore: { listServers: async () => [] } as never,
    }).listProjectCatalogTools('project_1');

    const hostedSearch = catalog.tools.filter((t) => t.normalizedToolName === WEB_SEARCH_TOOL.name);
    expect(hostedSearch).toHaveLength(1);
    expect(hostedSearch[0]?.id).toBe(`hosted:${WEB_SEARCH_TOOL.name}`);
    expect(hostedSearch[0]?.title).toBe(WEB_SEARCH_TOOL.title);
  });

  it('surfaces connection availability from the joined server', async () => {
    const catalog = await serviceWith({
      catalogStore: {
        listTools: async () => [persistedTool()],
        getCatalogVersion: async () => 7,
      } as never,
      serverStore: {
        listServers: async () => [persistedServer({ enabled: false })],
      } as never,
    }).listProjectCatalogTools('project_1');

    const federated = catalog.tools.find((t) => t.origin === 'federation');
    expect(federated?.availability).toEqual({ state: 'unavailable', reason: 'server_disabled' });
  });

  it('orders the merged catalog by tool name', async () => {
    const catalog = await serviceWith({
      catalogStore: {
        listTools: async () => [
          persistedTool({ normalizedToolName: 'zulu_op' }),
          persistedTool({ id: 'mcp_tool_2', normalizedToolName: 'alpha_op' }),
        ],
        getCatalogVersion: async () => 7,
      } as never,
      serverStore: {
        listServers: async () => [persistedServer()],
      } as never,
    }).listProjectCatalogTools('project_1');

    const federatedNames = catalog.tools
      .filter((t) => t.origin === 'federation')
      .map((t) => t.normalizedToolName);
    expect(federatedNames).toEqual(['alpha_op', 'zulu_op']);
  });
});
