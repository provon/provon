import { describe, expect, it } from 'vitest';
import { catalogViewFromPersistedTool, hostedDescriptorToCatalogView } from './catalog-view.js';
import { WEB_SEARCH_TOOL } from './hosted/index.js';
import type { McpServerRecord } from './servers.js';
import type { McpToolRecord } from './tools.js';

function federationTool(overrides: Partial<McpToolRecord> = {}): McpToolRecord {
  return {
    id: 'mcp_tool_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    serverId: 'mcp_srv_1',
    source: 'federation',
    normalizedToolName: 'list_orders',
    title: 'List orders',
    description: 'List orders',
    inputSchema: { type: 'object' },
    publishState: 'published',
    catalogVersion: 7,
    lastSyncedAt: 100,
    ...overrides,
  };
}

function server(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: 'mcp_srv_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    displayName: 'Orders API',
    sourceKind: 'openapi',
    baseUrl: 'https://api.example.test',
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'reachable',
    lastPingAt: 100,
    ...overrides,
  };
}

describe('hostedDescriptorToCatalogView', () => {
  it('projects a code-defined hosted tool with no server row and no upstream', () => {
    const view = hostedDescriptorToCatalogView(WEB_SEARCH_TOOL, 3);
    expect(view).toMatchObject({
      id: 'hosted:web_search',
      origin: 'hosted',
      serverId: null,
      normalizedToolName: 'web_search',
      title: 'Web search',
      publishState: 'published',
      catalogVersion: 3,
      lastSyncedAt: null,
      httpMethod: null,
      httpPath: null,
      connection: null,
      defaultAllowed: true,
      availability: { state: 'available' },
    });
  });

  it('carries the descriptor input schema verbatim', () => {
    const view = hostedDescriptorToCatalogView(WEB_SEARCH_TOOL, 1);
    expect(view.inputSchema).toEqual(WEB_SEARCH_TOOL.inputSchema);
  });
});

describe('catalogViewFromPersistedTool', () => {
  it('projects a federation tool with connection display facts but no endpoint leak', () => {
    const view = catalogViewFromPersistedTool(federationTool(), server());
    expect(view.origin).toBe('federation');
    expect(view.serverId).toBe('mcp_srv_1');
    expect(view.defaultAllowed).toBe(false);
    expect(view.connection).toEqual({
      serverId: 'mcp_srv_1',
      displayName: 'Orders API',
      sourceKind: 'openapi',
      connectionStatus: 'reachable',
      enabled: true,
    });
    // The upstream URL must never surface on the page.
    expect(JSON.stringify(view)).not.toContain('api.example.test');
    expect(view.availability).toEqual({ state: 'available' });
  });

  it('keeps the generic http binding for OpenAPI-federated tools', () => {
    const view = catalogViewFromPersistedTool(
      federationTool({ httpMethod: 'GET', httpPath: '/orders' }),
      server(),
    );
    expect(view.httpMethod).toBe('GET');
    expect(view.httpPath).toBe('/orders');
  });

  it('marks a draft federation tool as unavailable without hiding it', () => {
    const view = catalogViewFromPersistedTool(federationTool({ publishState: 'draft' }), server());
    expect(view.publishState).toBe('draft');
    expect(view.availability).toEqual({ state: 'unavailable', reason: 'draft' });
  });

  it('marks an archived federation tool as unavailable', () => {
    const view = catalogViewFromPersistedTool(
      federationTool({ publishState: 'archived' }),
      server(),
    );
    expect(view.availability).toEqual({ state: 'unavailable', reason: 'archived' });
  });

  it('treats a disabled upstream server as unavailable', () => {
    const view = catalogViewFromPersistedTool(federationTool(), server({ enabled: false }));
    expect(view.availability).toEqual({ state: 'unavailable', reason: 'server_disabled' });
  });

  it('treats an unreachable upstream server as unavailable', () => {
    const view = catalogViewFromPersistedTool(
      federationTool(),
      server({ connectionStatus: 'unreachable' }),
    );
    expect(view.availability).toEqual({ state: 'unavailable', reason: 'server_unreachable' });
  });

  it('treats a missing server row as unreachable rather than throwing', () => {
    const view = catalogViewFromPersistedTool(federationTool(), null);
    expect(view.connection).toBeNull();
    expect(view.availability).toEqual({ state: 'unavailable', reason: 'server_unreachable' });
  });

  it('rejects persisted hosted rows because descriptors are the only source of truth', () => {
    expect(() =>
      catalogViewFromPersistedTool(
        federationTool({
          id: 'mcp_tool_hosted',
          serverId: null,
          source: 'hosted',
          normalizedToolName: 'legacy_hosted',
        }),
        null,
      ),
    ).toThrow(/persisted hosted tools are invalid/i);
  });
});
