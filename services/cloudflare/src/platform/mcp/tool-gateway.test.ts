import { describe, expect, it } from 'vitest';
import type { McpToolCaller } from '@provon/api/mcp/tool-gateway';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpGuardrail,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry } from '@provon/mcp/hosted';
import type {
  McpDecisionScope,
  McpRuntimeStateClient,
  McpToolAuthorization,
} from './runtime-state.js';
import { createWorkerMcpToolGateway } from './tool-gateway.js';

const ORG = 'org_1';
const PROJECT = 'project_1';
const caller: McpToolCaller = {
  projectId: PROJECT,
  organizationId: ORG,
  principal: { kind: 'api_key', ref: 'key_1' },
};

/** Fake DO client: fixed-window buckets and per-scope decision snapshots. */
function fakeRuntimeState(): McpRuntimeStateClient & {
  rateCalls: number;
  denyNextRate(): void;
} {
  const buckets = new Map<string, number>();
  const snapshots = new Map<string, McpToolAuthorization>();
  let forceDenyNext = false;

  const snapshotKey = (
    principalKey: string,
    scope: McpDecisionScope,
    policyVersion: number,
  ): string =>
    scope.kind === 'read'
      ? `${principalKey}:read:v${policyVersion}`
      : `${principalKey}:invoke:${scope.toolName}:v${policyVersion}`;

  const client: McpRuntimeStateClient = {
    async readDecision({ principalKey, policyVersion, scope }) {
      return snapshots.get(snapshotKey(principalKey, scope, policyVersion)) ?? null;
    },
    async consumeRateAndReadDecision({ principalKey, policyVersion, scope, rate }) {
      const key = `${principalKey}:${rate.key}`;
      const count = buckets.get(key) ?? 0;
      if (forceDenyNext) {
        forceDenyNext = false;
        return {
          rate: { allowed: false, retryAfterMs: 5_000 },
          decision: snapshots.get(snapshotKey(principalKey, scope, policyVersion)) ?? null,
        };
      }
      if (count < rate.limit) {
        buckets.set(key, count + 1);
        return {
          rate: { allowed: true, retryAfterMs: 0 },
          decision: snapshots.get(snapshotKey(principalKey, scope, policyVersion)) ?? null,
        };
      }
      return {
        rate: { allowed: false, retryAfterMs: rate.windowMs },
        decision: snapshots.get(snapshotKey(principalKey, scope, policyVersion)) ?? null,
      };
    },
    async adoptDecision({ principalKey, policyVersion, scope, authorization }) {
      snapshots.set(snapshotKey(principalKey, scope, policyVersion), authorization);
    },
  };
  return Object.assign(client, {
    get rateCalls() {
      return buckets.size;
    },
    denyNextRate() {
      forceDenyNext = true;
    },
  });
}

function toolRow(
  partial: Partial<{
    id: string;
    normalizedToolName: string;
    serverId: string | null;
    publishState: string;
  }>,
): Record<string, unknown> {
  return {
    id: partial.id ?? 'tool_1',
    organizationId: ORG,
    projectId: PROJECT,
    serverId: partial.serverId ?? null,
    source: 'federation',
    normalizedToolName: partial.normalizedToolName ?? 'test_hosted_tool',
    title: partial.normalizedToolName ?? 'tool',
    description: '',
    inputSchema: {},
    publishState: partial.publishState ?? 'published',
    catalogVersion: 1,
    lastSyncedAt: 0,
    httpMethod: null,
    httpPath: null,
  };
}

function serverRow(
  partial: Partial<{
    id: string;
    sourceKind: string;
    baseUrl: string | null;
    connectionStatus?: string;
    authStatus?: string;
  }>,
): Record<string, unknown> {
  return {
    id: partial.id ?? 'server_1',
    organizationId: ORG,
    projectId: PROJECT,
    displayName: 'Upstream',
    sourceKind: partial.sourceKind ?? 'mcp',
    baseUrl: partial.baseUrl ?? 'https://upstream.example/mcp',
    openapiSpec: null,
    enabled: true,
    connectionStatus: partial.connectionStatus ?? 'reachable',
    authStatus: partial.authStatus ?? 'not_required',
    lastPingAt: 0,
  };
}

function policyRow(effect: 'allow' | 'deny', actions: string[], toolNames: string[] | null) {
  return {
    id: 'pol_1',
    organizationId: ORG,
    projectId: PROJECT,
    effect,
    priority: 0,
    principalKind: 'api_key' as const,
    principalRef: 'key_1',
    serverIds: null,
    toolNames,
    actions: actions as never,
    createdBy: null,
  };
}

interface FakeStores {
  catalogTools: Record<string, unknown>[];
  policies: Record<string, unknown>[];
  poolCalls: { toolName: string; args: unknown }[];
  credentials?: Record<string, unknown>[];
  serverOverrides?: Record<string, unknown>;
  /** Project-wide MCP gateway master switch; defaults to enabled. */
  gatewayPaused?: boolean;
}

function buildToolGateway(
  stores: FakeStores,
  opts: {
    guardrail?: McpGuardrail;
    defaultAllowHosted?: boolean;
    toolCheckSettings?: import('@provon/api/mcp/project-tool-checks').ToolCheckPolicySource;
    toolCheckModelClient?: import('@provon/api/host-adapters/gateway-model-client').GatewayModelClient;
  } = {},
) {
  const pool: McpConnectionPool = {
    async listTools(): Promise<McpToolRecord[]> {
      return [];
    },
    async callTool(
      _server: McpServerRecord,
      _cred: McpUpstreamCredential,
      toolName: string,
      args: unknown,
    ): Promise<McpCallToolOutput> {
      stores.poolCalls.push({ toolName, args });
      return { content: [{ type: 'text', text: 'upstream-ok' }], isError: false };
    },
  };

  const hosted = createHostedToolRegistry();
  hosted.register(
    {
      name: 'test_hosted_tool',
      title: 'Test hosted tool',
      description: '',
      inputSchema: {},
      ...(opts.defaultAllowHosted ? { defaultAllow: true } : {}),
    },
    async () => ({
      content: [{ type: 'text', text: 'hosted-summary' }],
      isError: false,
    }),
  );

  const state = fakeRuntimeState();

  const toolGateway = createWorkerMcpToolGateway({
    serverStore: {
      async getServer() {
        return serverRow(stores.serverOverrides ?? {}) as never;
      },
      async unsealActiveCredential() {
        return null;
      },
      async listCredentials() {
        return stores.credentials ?? [];
      },
      async listCallableServerIds(input: { serverIds: readonly string[] }) {
        const overrides = stores.serverOverrides ?? {};
        const authStatus = (overrides['authStatus'] as string | undefined) ?? 'not_required';
        if (authStatus !== 'active' && authStatus !== 'not_required') return new Set<string>();
        if (authStatus === 'active') {
          const hasEnabledPrimary = (stores.credentials ?? []).some(
            (credential) => credential['role'] === 'primary' && credential['enabled'],
          );
          if (!hasEnabledPrimary) return new Set<string>();
        }
        return new Set(input.serverIds);
      },
    } as never,
    catalogStore: {
      async listTools() {
        return stores.catalogTools as never;
      },
      async getToolByName(input: { normalizedToolName: string }) {
        return (stores.catalogTools.find(
          (tool) => tool['normalizedToolName'] === input.normalizedToolName,
        ) ?? null) as never;
      },
      async getCatalogVersion() {
        return 1;
      },
    } as never,
    policyStore: {
      async listPolicies() {
        return stores.policies as never;
      },
      async getRevisions() {
        return { policyVersion: 1, catalogVersion: 1 } as never;
      },
      async getPolicyVersion() {
        return 1;
      },
    } as never,
    pool,
    hostedRegistry: hosted,
    guardrail: opts.guardrail ?? createMcpGuardrail(),
    toolCheckSettings: opts.toolCheckSettings,
    toolCheckModelClient: () => opts.toolCheckModelClient,
    runtimeState: state,
    gatewaySettingsStore: {
      async getSettings() {
        return stores.gatewayPaused ? { projectId: PROJECT, enabled: false } : null;
      },
    } as never,
  });

  return { toolGateway, pool, state };
}

describe('WorkerMcpToolGateway', () => {
  it('blocks a configured deny condition before upstream execution', async () => {
    const stores: FakeStores = {
      catalogTools: [toolRow({ normalizedToolName: 'lookup', serverId: 'server_1' })],
      policies: [policyRow('allow', ['invoke'], null)],
      poolCalls: [],
    };
    const toolCheckSettings = {
      get: async () => ({
        config: { mode: 'enforce' as const },
        rules: [
          {
            id: 'provon.guard.tool-call-denylist',
            enabled: true,
            config: {
              action: 'block',
              rules: [{ toolPattern: '*', field: 'project', op: 'eq', value: 'restricted' }],
            },
          },
        ],
      }),
    };
    const { toolGateway } = buildToolGateway(stores, { toolCheckSettings });
    const name = String(stores.catalogTools[0]!['normalizedToolName']);
    expect(
      (await toolGateway.scope(caller).invokeTool(name, { project: 'restricted' })).isError,
    ).toBe(true);
    expect(stores.poolCalls).toHaveLength(0);
    expect(
      (await toolGateway.scope(caller).invokeTool(name, { project: 'ordinary' })).isError,
    ).toBe(false);
    expect(stores.poolCalls).toHaveLength(1);
  });
  it('withholds reviewed output but does not undo the tool call', async () => {
    const stores: FakeStores = {
      catalogTools: [toolRow({ normalizedToolName: 'lookup', serverId: 'server_1' })],
      policies: [policyRow('allow', ['invoke'], null)],
      poolCalls: [],
    };
    const toolCheckSettings = {
      get: async () => ({
        config: { mode: 'enforce' as const },
        rules: [
          {
            id: 'provon.guard.injection',
            enabled: true,
            config: { action: 'block', model: 'm' },
          },
        ],
      }),
    };
    const toolCheckModelClient = {
      chat: async () => ({
        content: '{"verdict":"block","category":"indirect_injection"}',
        modelName: 'm',
        requestId: 'r',
        raw: '',
      }),
      decide: async () => ({
        content: '{"verdict":"block","category":"indirect_injection"}',
        modelName: 'm',
        requestId: 'r',
        raw: '',
      }),
      resolveDefaultDecisionModel: async () => null,
    };
    const { toolGateway } = buildToolGateway(stores, { toolCheckSettings, toolCheckModelClient });
    const result = await toolGateway
      .scope(caller)
      .invokeTool(String(stores.catalogTools[0]!['normalizedToolName']), {});
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('upstream-ok');
    expect(stores.poolCalls).toHaveLength(1);
  });
  it('exposes and invokes a default hosted tool for an API-key Agent without a policy', async () => {
    const stores: FakeStores = { catalogTools: [], policies: [], poolCalls: [] };
    const { toolGateway } = buildToolGateway(stores, { defaultAllowHosted: true });

    await expect(toolGateway.scope(caller).listTools()).resolves.toEqual([
      expect.objectContaining({ normalizedToolName: 'test_hosted_tool' }),
    ]);
    await expect(
      toolGateway.scope(caller).invokeTool('test_hosted_tool', {}),
    ).resolves.toMatchObject({
      isError: false,
      content: [{ type: 'text', text: 'hosted-summary' }],
    });
  });

  it('lets an explicit deny override a default hosted tool', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('deny', ['read', 'invoke'], ['test_hosted_tool'])],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores, { defaultAllowHosted: true });

    await expect(toolGateway.scope(caller).listTools()).resolves.toEqual([]);
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32001);
  });

  it('invokes a hosted tool with no persisted row when allowed', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('allow', ['read', 'invoke'], null)],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores);
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', {});
    expect(result.isError).toBe(false);
    expect(result.content).toEqual([{ type: 'text', text: 'hosted-summary' }]);
  });

  it('returns method not found when an unregistered tool has no persisted row', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('allow', ['read', 'invoke'], null)],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores);
    const result = await toolGateway.scope(caller).invokeTool('does_not_exist', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32601);
  });

  it('denies invocation when no allow policy matches', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('deny', ['read', 'invoke'], null)],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores);
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32001);
  });

  it('hides and rejects tools whose server has no ready primary credential', async () => {
    const stores: FakeStores = {
      catalogTools: [
        toolRow({ normalizedToolName: 'calc', serverId: 'server_1', publishState: 'published' }),
      ],
      policies: [policyRow('allow', ['read', 'invoke'], null)],
      poolCalls: [],
      // A verified primary exists but is paused → axis stays `active`, yet no
      // enabled primary seals an identity, so the server must be excluded.
      serverOverrides: { authStatus: 'active' },
      credentials: [
        {
          id: 'cred_1',
          serverId: 'server_1',
          kind: 'static_secret',
          authMethod: 'authorization_bearer',
          role: 'primary',
          enabled: false,
          lastVerifiedAt: 1,
        },
      ],
    };
    const { toolGateway } = buildToolGateway(stores);

    // The cataloged tool is hidden from listTools even though the row is retained.
    const listed = await toolGateway.scope(caller).listTools();
    expect(listed.find((t) => t.normalizedToolName === 'calc')).toBeUndefined();

    // And a direct invoke is rejected before any outbound call — no anonymous fallback.
    const result = await toolGateway.scope(caller).invokeTool('calc', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32001);
    expect(stores.poolCalls).toHaveLength(0);
  });

  it('rate-limits repeated tool calls', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('allow', ['invoke'], null)],
      poolCalls: [],
    };
    const { toolGateway, state } = buildToolGateway(stores);
    // Drive the DO client to deny the very next call via the fake rate gate.
    state.denyNextRate();
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32002);
    expect(JSON.stringify(result.content)).toContain('Rate limit');
  });

  it('rejects credential-shaped arguments at the guardrail', async () => {
    const stores: FakeStores = {
      catalogTools: [],
      policies: [policyRow('allow', ['invoke'], null)],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores);
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', { token: 'abc' });
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32001);
  });

  it('lists only published, allow-scoped tools', async () => {
    const stores: FakeStores = {
      catalogTools: [
        toolRow({ normalizedToolName: 'test_hosted_tool', publishState: 'published' }),
        toolRow({ id: 'tool_2', normalizedToolName: 'draft_tool', publishState: 'draft' }),
      ],
      policies: [policyRow('allow', ['read'], ['test_hosted_tool'])],
      poolCalls: [],
    };
    const { toolGateway } = buildToolGateway(stores);
    const tools = await toolGateway.scope(caller).listTools();
    expect(tools.map((t) => t.normalizedToolName)).toEqual(['test_hosted_tool']);
  });

  it('pauses the whole gateway: hides all tools and rejects every invoke', async () => {
    const stores: FakeStores = {
      catalogTools: [
        toolRow({ normalizedToolName: 'test_hosted_tool', publishState: 'published' }),
      ],
      policies: [policyRow('allow', ['read', 'invoke'], null)],
      poolCalls: [],
      gatewayPaused: true,
    };
    const { toolGateway } = buildToolGateway(stores, { defaultAllowHosted: true });

    await expect(toolGateway.scope(caller).listTools()).resolves.toEqual([]);
    const result = await toolGateway.scope(caller).invokeTool('test_hosted_tool', {});
    expect(result.isError).toBe(true);
    expect(result.rpcErrorCode).toBe(-32004);
    expect(stores.poolCalls).toHaveLength(0);
  });
});
