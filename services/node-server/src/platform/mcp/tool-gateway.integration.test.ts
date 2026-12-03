import { describe, expect, it, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry } from '@provon/mcp/hosted';
import { createNodeMcpToolGateway } from './tool-gateway.js';

const ORG_ID = 'org_1';
const PROJECT_ID = 'project_1';
const SECRET_KEY = 'test-integration-secret-key';

async function bootstrap(): Promise<{
  client: Client;
  stores: ReturnType<typeof createMcpStores>;
}> {
  const client = createClient({
    url: `file:${join(tmpdir(), `provon-mcp-dp-${randomUUID()}.db`)}`,
  });
  await client.batch([
    `CREATE TABLE organizations (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard', created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE projects (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', raw_payload_retention_days INTEGER NOT NULL DEFAULT 30,
      archive_enabled INTEGER NOT NULL DEFAULT 1, default_dashboard_id TEXT,
      activated_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_servers (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      display_name TEXT NOT NULL, source_kind TEXT NOT NULL,
      base_url TEXT, openapi_spec_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      connection_status TEXT NOT NULL DEFAULT 'unknown',
      auth_status TEXT NOT NULL DEFAULT 'not_required'
        CHECK (auth_status IN ('not_required','missing','active','invalid','revoked')),
      last_ping_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_server_credentials (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, server_id TEXT NOT NULL,
      label TEXT, kind TEXT NOT NULL DEFAULT 'static_secret',
      auth_method TEXT NOT NULL DEFAULT 'authorization_bearer', role TEXT NOT NULL DEFAULT 'backup',
      encrypted_secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      secret_version INTEGER NOT NULL DEFAULT 1, last_verified_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_credential_audit_events (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, server_id TEXT NOT NULL,
      credential_id TEXT, actor_kind TEXT NOT NULL, actor_ref TEXT NOT NULL,
      action TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE mcp_tools (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, server_id TEXT NOT NULL,
      normalized_tool_name TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', input_schema_json TEXT NOT NULL DEFAULT '{}',
      http_method TEXT, http_path TEXT,
      publish_state TEXT NOT NULL DEFAULT 'draft', catalog_version INTEGER NOT NULL DEFAULT 1,
      last_synced_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE UNIQUE INDEX idx_mcp_tools_server_tool_unique ON mcp_tools (server_id, normalized_tool_name)
      WHERE deleted_at IS NULL`,
    `CREATE TABLE mcp_access_policies (
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, effect TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0, principal_kind TEXT NOT NULL, principal_ref TEXT NOT NULL,
      scope_server_ids_json TEXT, scope_tool_names_json TEXT, actions_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_revisions (
      project_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, policy_version INTEGER NOT NULL DEFAULT 1,
      catalog_version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE project_mcp_gateway_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `INSERT INTO organizations (id, slug, name, created_at, updated_at) VALUES ('org_1', 'org-1', 'Org 1', 0, 0)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at) VALUES ('project_1', 'org_1', 'project-1', 'Project 1', 0, 0)`,
  ]);
  return {
    client,
    stores: createMcpStores({
      metaDb: createMetaDb(client),
      credentialSecretKey: SECRET_KEY,
    }),
  };
}

interface FakePoolCall {
  serverId: string;
  toolName: string;
  args: unknown;
  credential: McpUpstreamCredential;
}

function createFakePool(): { pool: McpConnectionPool; calls: FakePoolCall[] } {
  const calls: FakePoolCall[] = [];
  const pool: McpConnectionPool = {
    async listTools(_server: McpServerRecord): Promise<McpToolRecord[]> {
      return [
        {
          normalizedToolName: 'getWeather',
          title: 'Get weather',
          description: 'Weather',
          inputSchema: { type: 'object' },
        },
      ];
    },
    async callTool(
      server: McpServerRecord,
      credential: McpUpstreamCredential,
      toolName: string,
      args: unknown,
    ): Promise<McpCallToolOutput> {
      calls.push({ serverId: server.id, toolName, args, credential });
      return { content: [{ type: 'text', text: 'sunny' }], isError: false };
    },
  };
  return { pool, calls };
}

describe('NodeMcpToolGateway (integration)', () => {
  let stores: ReturnType<typeof createMcpStores>;
  let fake: ReturnType<typeof createFakePool>;
  let serverId: string;
  let credentialId: string;

  beforeEach(async () => {
    const h = await bootstrap();
    stores = h.stores;
    fake = createFakePool();
    const server = await stores.serverStore.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Acme upstream',
      sourceKind: 'mcp',
      baseUrl: 'https://api.acme.test/mcp',
      enabled: true,
      connectionStatus: 'reachable',
    });
    serverId = server.id;
    const credential = await stores.serverStore.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      label: 'default',
      secret: 'upstream-secret-123',
      authMethod: 'authorization_bearer',
      actor: { kind: 'system', ref: 'test' },
    });
    credentialId = credential.id;
    // New credentials are backups; isolation-verify then promote to establish
    // the active primary so the server's persisted auth axis is callable.
    await stores.serverStore.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      credentialId: credential.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      credentialId: credential.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.catalogStore.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      normalizedToolName: 'getWeather',
      title: 'Get weather',
      inputSchema: { type: 'object' },
      publishState: 'published',
    });
  });

  const caller = (ref: string) => ({
    projectId: PROJECT_ID,
    organizationId: ORG_ID,
    principal: { kind: 'user' as const, ref },
  });

  function makeToolGateway(
    options: {
      defaultAllowHosted?: boolean;
      toolCheckSettings?: import('@provon/api/mcp/project-tool-checks').ToolCheckPolicySource;
    } = {},
  ) {
    const hostedRegistry = createHostedToolRegistry();
    if (options.defaultAllowHosted) {
      hostedRegistry.register(
        {
          name: 'default_hosted_tool',
          title: 'Default hosted tool',
          description: '',
          inputSchema: {},
          defaultAllow: true,
        },
        async () => ({ content: [{ type: 'text', text: 'hosted-ok' }], isError: false }),
      );
    }
    return createNodeMcpToolGateway({
      ...stores,
      pool: fake.pool,
      hostedRegistry,
      guardrail: createMcpGuardrail(),
      toolCheckSettings: options.toolCheckSettings,
    });
  }

  it('applies the same denylist to hosted tools without granting or executing anything', async () => {
    let executions = 0;
    const hostedRegistry = createHostedToolRegistry();
    hostedRegistry.register(
      { name: 'lookup', title: 'lookup', description: '', inputSchema: {}, defaultAllow: true },
      async () => {
        executions++;
        return { content: 'ordinary', isError: false };
      },
    );
    const gateway = createNodeMcpToolGateway({
      ...stores,
      pool: fake.pool,
      hostedRegistry,
      guardrail: createMcpGuardrail(),
      toolCheckSettings: {
        get: async () => ({
          config: { mode: 'enforce' as const },
          rules: [
            {
              id: 'provon.guard.tool-call-denylist',
              enabled: true,
              config: { action: 'block', rules: [{ tool: 'lookup' }] },
            },
          ],
        }),
      },
    });
    const result = await gateway.scope(caller('user_1')).invokeTool('lookup', {});
    expect(result.isError).toBe(true);
    expect(executions).toBe(0);
  });

  it('blocks configured argument conditions before calling the authorized upstream', async () => {
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['invoke'],
    });
    const toolCheckSettings = {
      get: async () => ({
        config: { mode: 'enforce' as const },
        rules: [
          {
            id: 'provon.guard.tool-call-denylist',
            enabled: true,
            config: {
              action: 'block',
              rules: [{ tool: 'getWeather', field: 'city', op: 'eq', value: 'restricted' }],
            },
          },
        ],
      }),
    };
    const gateway = makeToolGateway({ toolCheckSettings });
    const blocked = await gateway
      .scope(caller('user_1'))
      .invokeTool('getWeather', { city: 'restricted' });
    expect(blocked.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
    const allowed = await gateway
      .scope(caller('user_1'))
      .invokeTool('getWeather', { city: 'ordinary' });
    expect(allowed.isError).toBe(false);
    expect(fake.calls).toHaveLength(1);
  });

  it('defaults-denies: no policy means no tools and no invocation', async () => {
    const dp = makeToolGateway();
    await expect(dp.scope(caller('user_1')).listTools()).resolves.toEqual([]);
    const out = await dp.scope(caller('user_1')).invokeTool('getWeather', { city: 'BJ' });
    expect(out.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });

  it('hides a server tool and rejects invoke when its primary credential is paused', async () => {
    // An allow policy exists, but pausing the active primary (enabled=false)
    // means the `active` axis no longer has an unsealable identity: the catalog
    // row is retained yet must not surface or be invocable (no anonymous
    // fall-through).
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });
    await stores.serverStore.pauseCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      credentialId,
      actor: { kind: 'system', ref: 'test' },
    });
    const dp = makeToolGateway();
    const listed = await dp.scope(caller('user_1')).listTools();
    expect(listed.find((t) => t.normalizedToolName === 'getWeather')).toBeUndefined();
    const out = await dp.scope(caller('user_1')).invokeTool('getWeather', { city: 'BJ' });
    expect(out.isError).toBe(true);
    expect(out.rpcErrorCode).toBe(-32001);
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses to promote an unverified backup and leaves the old primary in place', async () => {
    // A new backup that has never passed isolation verification must not be
    // promoted; the store hard gate rejects it and the existing primary survives.
    const candidate = await stores.serverStore.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      label: 'unverified',
      secret: 'second-secret',
      authMethod: 'authorization_bearer',
      actor: { kind: 'system', ref: 'test' },
    });
    await expect(
      stores.serverStore.promoteCredentialAsPrimary({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId,
        credentialId: candidate.id,
        actor: { kind: 'system', ref: 'test' },
      }),
    ).rejects.toThrow();

    // The old primary (credentialId) is still the active one.
    const remaining = await stores.serverStore.listCredentials({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      includeDisabled: true,
    });
    const primary = remaining.find((c) => c.role === 'primary');
    expect(primary?.id).toBe(credentialId);
  });

  it('allows a default hosted tool only when no matching rule exists', async () => {
    const dp = makeToolGateway({ defaultAllowHosted: true });
    await expect(dp.scope(caller('user_1')).listTools()).resolves.toEqual([
      expect.objectContaining({ normalizedToolName: 'default_hosted_tool' }),
    ]);
    await expect(
      dp.scope(caller('user_1')).invokeTool('default_hosted_tool', {}),
    ).resolves.toMatchObject({
      isError: false,
    });

    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'deny',
      principalKind: 'user',
      principalRef: 'user_1',
      toolNames: ['default_hosted_tool'],
      actions: ['read', 'invoke'],
    });

    await expect(dp.scope(caller('user_1')).listTools()).resolves.toEqual([]);
    const denied = await dp.scope(caller('user_1')).invokeTool('default_hosted_tool', {});
    expect(denied.isError).toBe(true);
  });

  it('allows the permitted principal, scopes tools, and calls the upstream with the sealed credential', async () => {
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });
    const dp = makeToolGateway();
    // permitted principal sees the tool
    const allowed = await dp.scope(caller('user_1')).listTools();
    expect(allowed.map((t) => t.normalizedToolName)).toEqual(['getWeather']);
    // unlisted principal sees nothing
    await expect(dp.scope(caller('user_2')).listTools()).resolves.toEqual([]);

    // invoke routes through the pool with the sealed outbound credential, never the inbound bearer
    const out = await dp.scope(caller('user_1')).invokeTool('getWeather', { city: 'BJ' });
    expect(out.isError).toBe(false);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].toolName).toBe('getWeather');
    expect(fake.calls[0].args).toEqual({ city: 'BJ' });
    expect(fake.calls[0].credential?.headerName).toBe('Authorization');
    expect(fake.calls[0].credential?.headerValue).toBe('Bearer upstream-secret-123');
    // The rotation identity pairs credential row id + secretVersion and is not the secret.
    expect(fake.calls[0].credential?.credentialIdentity).toContain(`${credentialId}:`);

    // denied principal cannot invoke
    const denied = await dp.scope(caller('user_2')).invokeTool('getWeather', { city: 'BJ' });
    expect(denied.isError).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });

  it('fail-closed: arguments shaped like credentials are rejected before reaching the pool', async () => {
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });
    const dp = makeToolGateway();
    const out = await dp.scope(caller('user_1')).invokeTool('getWeather', {
      authorization: 'Bearer leaked-token',
    });
    expect(out.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });

  it('gateway master switch: pause hides all tools and blocks invoke, resume restores them', async () => {
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });
    const dp = makeToolGateway();

    // Before pausing the permitted principal sees the tool.
    expect((await dp.scope(caller('user_1')).listTools()).map((t) => t.normalizedToolName)).toEqual(
      ['getWeather'],
    );

    // Pause the project-wide master switch.
    await stores.gatewaySettingsStore.setEnabled(PROJECT_ID, false);
    await expect(dp.scope(caller('user_1')).listTools()).resolves.toEqual([]);
    const blocked = await dp.scope(caller('user_1')).invokeTool('getWeather', { city: 'BJ' });
    expect(blocked.isError).toBe(true);
    expect(blocked.rpcErrorCode).toBe(-32004);
    expect(fake.calls).toHaveLength(0);

    // Resume restores the catalog without touching the per-server connection.
    await stores.gatewaySettingsStore.setEnabled(PROJECT_ID, true);
    expect((await dp.scope(caller('user_1')).listTools()).map((t) => t.normalizedToolName)).toEqual(
      ['getWeather'],
    );
  });

  it('drift: an archived (no-longer-discovered) tool is neither listed nor invocable', async () => {
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });
    const dp = makeToolGateway();

    const before = await dp.scope(caller('user_1')).listTools();
    expect(before.map((t) => t.normalizedToolName)).toEqual(['getWeather']);

    // upstream dropped the tool; sync archives it
    const toolRows = await stores.catalogStore.listTools({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId,
      publishState: 'published',
    });
    await stores.catalogStore.setPublishState({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      toolId: toolRows[0].id,
      publishState: 'archived',
    });

    await expect(dp.scope(caller('user_1')).listTools()).resolves.toEqual([]);
    const out = await dp.scope(caller('user_1')).invokeTool('getWeather', { city: 'BJ' });
    expect(out.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });
});
