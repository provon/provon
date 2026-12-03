import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import { describe, expect, it } from 'vitest';
import {
  mcpCatalogExposureSummary,
  mcpConnectTargets,
  mcpServerAttentionReasons,
  mcpServerSetupSteps,
  mcpServerToolCoverage,
  mcpToolAccessCoverage,
  mcpToolCounts,
} from './mcp-tool-exposure';

function tool(overrides: Partial<McpCatalogToolView> = {}): McpCatalogToolView {
  return {
    id: 'tool_1',
    origin: 'federation',
    serverId: 'srv_1',
    normalizedToolName: 'search',
    title: 'Search',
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

function policy(overrides: Partial<McpAccessPolicy> = {}): McpAccessPolicy {
  return {
    id: 'pol_1',
    projectId: 'proj_1',
    effect: 'allow',
    priority: 100,
    principal: { kind: 'api_key', ref: 'key_1' },
    serverIds: null,
    toolNames: null,
    actions: ['read', 'invoke'],
    createdBy: null,
    ...overrides,
  };
}

function server(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: 'srv_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    displayName: 'Upstream',
    sourceKind: 'mcp',
    baseUrl: 'https://upstream.example/mcp',
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'reachable',
    authStatus: 'active',
    lastPingAt: 1,
    ...overrides,
  };
}

describe('mcpToolCounts', () => {
  it('separates publish states and counts deprecated as listed', () => {
    const counts = mcpToolCounts([
      tool({ id: 'a', publishState: 'published' }),
      tool({ id: 'b', publishState: 'deprecated' }),
      tool({ id: 'c', publishState: 'draft' }),
      tool({ id: 'd', publishState: 'archived' }),
    ]);
    expect(counts).toEqual({
      total: 4,
      published: 1,
      draft: 1,
      deprecated: 1,
      archived: 1,
      listed: 2,
    });
  });
});

describe('mcpToolAccessCoverage', () => {
  it('treats a default-allowed hosted tool as callable without a rule', () => {
    const coverage = mcpToolAccessCoverage(
      tool({
        origin: 'hosted',
        serverId: null,
        normalizedToolName: 'web_search',
        defaultAllowed: true,
      }),
      [],
    );
    expect(coverage.state).toBe('default_allow');
  });

  it('counts an allow rule with invoke as call coverage', () => {
    expect(mcpToolAccessCoverage(tool(), [policy()]).state).toBe('call');
  });

  it('distinguishes discover-only coverage from none', () => {
    expect(mcpToolAccessCoverage(tool(), [policy({ actions: ['read'] })]).state).toBe(
      'discover_only',
    );
    expect(mcpToolAccessCoverage(tool(), [policy({ effect: 'deny' })]).state).toBe('none');
  });

  it('does not let a server-scoped rule cover a hosted tool', () => {
    const hosted = tool({
      origin: 'hosted',
      serverId: null,
      normalizedToolName: 'web_search',
      defaultAllowed: false,
    });
    expect(mcpToolAccessCoverage(hosted, [policy({ serverIds: ['srv_1'] })]).state).toBe('none');
    expect(
      mcpToolAccessCoverage(hosted, [policy({ serverIds: null, toolNames: ['web_search'] })]).state,
    ).toBe('call');
  });

  it('does not let a rule for another server cover the tool', () => {
    expect(mcpToolAccessCoverage(tool(), [policy({ serverIds: ['srv_2'] })]).state).toBe('none');
  });
});

describe('mcpServerToolCoverage', () => {
  it('counts listed tools with call coverage and distinct allow rules', () => {
    const tools = [tool({ id: 'a' }), tool({ id: 'b' }), tool({ id: 'c', publishState: 'draft' })];
    const coverage = mcpServerToolCoverage('srv_1', tools, [
      policy({ id: 'pol_1', toolNames: ['search'] }),
      policy({ id: 'pol_2', toolNames: ['missing'] }),
    ]);
    expect(coverage.counts.listed).toBe(2);
    expect(coverage.allowedListed).toBe(2);
    expect(coverage.allowRuleCount).toBe(1);
  });

  it('ignores tools owned by other servers', () => {
    const coverage = mcpServerToolCoverage('srv_1', [tool({ serverId: 'srv_2' })], [policy()]);
    expect(coverage.counts.total).toBe(0);
    expect(coverage.allowedListed).toBe(0);
  });
});

describe('mcpCatalogExposureSummary', () => {
  it('reports listed tools over the whole catalog', () => {
    expect(
      mcpCatalogExposureSummary([
        tool({ id: 'a' }),
        tool({ id: 'b', publishState: 'deprecated' }),
        tool({ id: 'c', publishState: 'draft' }),
      ]),
    ).toEqual({ published: 2, total: 3 });
  });
});

describe('mcpConnectTargets', () => {
  it('returns only enabled servers with available published tools', () => {
    const targets = mcpConnectTargets(
      [
        server({ id: 'srv_1', displayName: 'Alpha' }),
        server({ id: 'srv_2', displayName: 'Beta' }),
        server({ id: 'srv_3', displayName: 'Gamma', enabled: false }),
      ],
      [
        tool({ id: 'a', serverId: 'srv_1' }),
        tool({ id: 'b', serverId: 'srv_1', publishState: 'deprecated' }),
        tool({ id: 'c', serverId: 'srv_2', publishState: 'draft' }),
        tool({
          id: 'd',
          serverId: 'srv_3',
          availability: { state: 'available' },
        }),
      ],
      [policy()],
      { policiesAvailable: true },
    );

    expect(targets).toEqual([{ id: 'srv_1', label: 'Alpha', toolCount: 2, access: 'call' }]);
  });

  it('keeps a published server without an allow rule and marks it not callable', () => {
    const targets = mcpConnectTargets([server({ displayName: 'Needs access' })], [tool()], [], {
      policiesAvailable: true,
    });

    expect(targets).toEqual([{ id: 'srv_1', label: 'Needs access', toolCount: 1, access: 'none' }]);
  });

  it('distinguishes discover-only coverage from no coverage', () => {
    const discoverOnly = mcpConnectTargets([server()], [tool()], [policy({ actions: ['read'] })], {
      policiesAvailable: true,
    });
    expect(discoverOnly[0]?.access).toBe('discover_only');

    const none = mcpConnectTargets([server()], [tool()], [], { policiesAvailable: true });
    expect(none[0]?.access).toBe('none');
  });

  it('does not warn about access when policies could not be loaded', () => {
    const targets = mcpConnectTargets([server()], [tool()], [], { policiesAvailable: false });
    expect(targets[0]?.access).toBe('call');
  });

  it('sorts targets by display name', () => {
    const targets = mcpConnectTargets(
      [server({ id: 'srv_b', displayName: 'Beta' }), server({ id: 'srv_a', displayName: 'Alpha' })],
      [tool({ id: 'a', serverId: 'srv_b' }), tool({ id: 'b', serverId: 'srv_a' })],
      [policy()],
      { policiesAvailable: true },
    );
    expect(targets.map((target) => target.label)).toEqual(['Alpha', 'Beta']);
  });
});

describe('mcpServerAttentionReasons', () => {
  const options = { gatewayPaused: false, policiesAvailable: true };

  it('returns no reasons for a disabled or paused server', () => {
    expect(mcpServerAttentionReasons(server({ enabled: false }), [], [], options)).toEqual([]);
    expect(
      mcpServerAttentionReasons(server(), [], [], { gatewayPaused: true, policiesAvailable: true }),
    ).toEqual([]);
  });

  it('flags a server that has never been tested', () => {
    expect(
      mcpServerAttentionReasons(server({ connectionStatus: 'unknown' }), [tool()], [], options),
    ).toContain('not_tested');
  });

  it('flags unreachable connections and missing credentials independently', () => {
    const reasons = mcpServerAttentionReasons(
      server({ connectionStatus: 'unreachable', authStatus: 'missing' }),
      [tool()],
      [policy()],
      options,
    );
    expect(reasons).toEqual(expect.arrayContaining(['unreachable', 'credential_issue']));
  });

  it('flags no tools, nothing published, and no allow rule', () => {
    expect(mcpServerAttentionReasons(server(), [], [], options)).toContain('no_tools');
    expect(
      mcpServerAttentionReasons(server(), [tool({ publishState: 'draft' })], [], options),
    ).toContain('nothing_published');
    expect(mcpServerAttentionReasons(server(), [tool()], [], options)).toContain('no_allow_rule');
  });

  it('does not report a missing allow rule when policies could not be loaded', () => {
    expect(
      mcpServerAttentionReasons(server(), [tool()], [], {
        gatewayPaused: false,
        policiesAvailable: false,
      }),
    ).not.toContain('no_allow_rule');
  });
});

describe('mcpServerSetupSteps', () => {
  it('orders the incomplete setup steps', () => {
    const steps = mcpServerSetupSteps(
      server({ connectionStatus: 'unknown', authStatus: 'missing' }),
      [],
      [],
    );
    expect(steps.map((step) => step.id)).toEqual(['test', 'credential', 'sync']);
  });

  it('asks for publish and access after tools exist', () => {
    expect(
      mcpServerSetupSteps(server(), [tool({ publishState: 'draft' })], []).map((step) => step.id),
    ).toEqual(['publish']);
    expect(mcpServerSetupSteps(server(), [tool()], []).map((step) => step.id)).toEqual(['allow']);
    expect(mcpServerSetupSteps(server(), [tool()], [policy()])).toEqual([]);
  });

  it('returns nothing for a disabled server', () => {
    expect(mcpServerSetupSteps(server({ enabled: false }), [], [])).toEqual([]);
  });
});
