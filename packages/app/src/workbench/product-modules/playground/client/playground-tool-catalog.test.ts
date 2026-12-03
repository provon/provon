import { describe, expect, it } from 'vitest';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { AgentToolSnapshot } from '@provon/playground/playground';
import {
  buildPlaygroundToolGroups,
  playgroundToolBlockedReason,
  toggleEnabledToolName,
} from './playground-tool-catalog';

function catalogTool(overrides: Partial<McpCatalogToolView>): McpCatalogToolView {
  return {
    id: overrides.id ?? `hosted:${overrides.normalizedToolName ?? 'tool'}`,
    origin: 'hosted',
    serverId: null,
    normalizedToolName: 'tool',
    title: 'Tool',
    description: '',
    inputSchema: {},
    publishState: 'published',
    catalogVersion: 1,
    lastSyncedAt: null,
    httpMethod: null,
    httpPath: null,
    connection: null,
    defaultAllowed: false,
    availability: { state: 'available' },
    ...overrides,
  };
}

function callableTool(name: string): AgentToolSnapshot {
  return {
    name,
    title: name,
    description: '',
    input_schema: {},
    catalog_version: 1,
  };
}

describe('buildPlaygroundToolGroups', () => {
  it('groups built-in tools under their built-in MCP and federation tools by server', () => {
    const catalog = [
      catalogTool({ normalizedToolName: 'web_search', title: 'Web search' }),
      catalogTool({
        id: 'tool_gh',
        origin: 'federation',
        serverId: 'srv_gh',
        normalizedToolName: 'create_issue',
        title: 'Create issue',
        connection: {
          serverId: 'srv_gh',
          displayName: 'GitHub MCP',
          sourceKind: 'mcp',
          connectionStatus: 'reachable',
          enabled: true,
        },
      }),
    ];
    const groups = buildPlaygroundToolGroups({
      catalog,
      callable: [callableTool('web_search'), callableTool('create_issue')],
      enabledToolNames: ['web_search'],
    });

    expect(groups.map((group) => group.key)).toEqual(['built-in:duckduckgo', 'server:srv_gh']);
    const [duckGroup, githubGroup] = groups;
    expect(duckGroup.rows[0]).toMatchObject({
      name: 'web_search',
      enabled: true,
      selectable: true,
    });
    expect(githubGroup.label).toBe('GitHub MCP');
    expect(githubGroup.rows[0]).toMatchObject({
      name: 'create_issue',
      enabled: false,
      selectable: true,
      blockedReason: null,
    });
  });

  it('marks published-but-unauthorized tools blocked with an authorization reason', () => {
    const catalog = [
      catalogTool({
        id: 'tool_secret',
        origin: 'federation',
        serverId: 'srv_1',
        normalizedToolName: 'secret_tool',
        title: 'Secret',
        connection: {
          serverId: 'srv_1',
          displayName: 'Private MCP',
          sourceKind: 'mcp',
          connectionStatus: 'reachable',
          enabled: true,
        },
      }),
    ];
    const [group] = buildPlaygroundToolGroups({
      catalog,
      callable: [],
      enabledToolNames: [],
    });
    expect(group.rows[0]).toMatchObject({
      selectable: false,
      enabled: false,
      blockedReason: 'Not authorized for you',
    });
  });

  it('projects connection and publish failures as distinct blocked reasons', () => {
    expect(
      playgroundToolBlockedReason(
        catalogTool({
          availability: { state: 'unavailable', reason: 'server_unreachable' },
        }),
      ),
    ).toBe('Connection unreachable');
    expect(
      playgroundToolBlockedReason(
        catalogTool({
          availability: { state: 'unavailable', reason: 'draft' },
        }),
      ),
    ).toBe('Not published');
  });

  it('still surfaces callable tools missing from the catalog projection', () => {
    const groups = buildPlaygroundToolGroups({
      catalog: [],
      callable: [callableTool('web_search')],
      enabledToolNames: ['web_search'],
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].rows[0]).toMatchObject({ name: 'web_search', selectable: true });
  });
});

describe('toggleEnabledToolName', () => {
  it('adds and removes a name without duplicates', () => {
    expect(toggleEnabledToolName(['web_search'], 'list_findings')).toEqual([
      'web_search',
      'list_findings',
    ]);
    expect(toggleEnabledToolName(['web_search', 'list_findings'], 'web_search')).toEqual([
      'list_findings',
    ]);
  });
});
