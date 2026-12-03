import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { createMcpManagementRoutes } from '@provon/api/mcp/management/routes';
import { createMcpProxyRoutes } from '@provon/api/mcp/proxy/routes';
import { createMcpManagementService } from '@provon/api/mcp/management/service';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import {
  RejectUnauthenticatedAuthResolver,
  SingleTenantAuthResolver,
  type AuthResolver,
} from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry } from '@provon/mcp/hosted';
import { createNodeMcpToolGateway } from './tool-gateway.js';

const ORG_ID = 'org_1';
const PROJECT_ID = 'project_1';
const SECRET_KEY = 'http-smoke-secret';

async function bootstrap(): Promise<Client> {
  const client = createClient({
    url: `file:${join(tmpdir(), `provon-mcp-http-${randomUUID()}.db`)}`,
  });
  await client.batch([
    `CREATE TABLE organizations (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE projects (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', raw_payload_retention_days INTEGER NOT NULL DEFAULT 30,
      archive_enabled INTEGER NOT NULL DEFAULT 1, default_dashboard_id TEXT, activated_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      display_name TEXT NOT NULL, source_kind TEXT NOT NULL,
      base_url TEXT, openapi_spec_json TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      connection_status TEXT NOT NULL DEFAULT 'unknown',
      auth_status TEXT NOT NULL DEFAULT 'not_required'
        CHECK (auth_status IN ('not_required','missing','active','invalid','revoked')),
      last_ping_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_server_credentials (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      server_id TEXT NOT NULL, label TEXT, kind TEXT NOT NULL DEFAULT 'static_secret',
      auth_method TEXT NOT NULL DEFAULT 'authorization_bearer', role TEXT NOT NULL DEFAULT 'backup',
      encrypted_secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      secret_version INTEGER NOT NULL DEFAULT 1, last_verified_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_credential_audit_events (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      server_id TEXT NOT NULL, credential_id TEXT, actor_kind TEXT NOT NULL, actor_ref TEXT NOT NULL,
      action TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE mcp_tools (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, server_id TEXT,
      source TEXT NOT NULL, normalized_tool_name TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', input_schema_json TEXT NOT NULL DEFAULT '{}',
      http_method TEXT, http_path TEXT,
      publish_state TEXT NOT NULL DEFAULT 'draft', catalog_version INTEGER NOT NULL DEFAULT 1,
      last_synced_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE UNIQUE INDEX idx_mcp_tools_server_tool_unique ON mcp_tools (server_id, normalized_tool_name)
      WHERE server_id IS NOT NULL AND deleted_at IS NULL`,
    `CREATE TABLE mcp_access_policies (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      effect TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, principal_kind TEXT NOT NULL, principal_ref TEXT NOT NULL,
      scope_server_ids_json TEXT, scope_tool_names_json TEXT, actions_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_revisions (project_id TEXT PRIMARY KEY, org_id TEXT NOT NULL,
      policy_version INTEGER NOT NULL DEFAULT 1, catalog_version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE project_mcp_gateway_settings (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `INSERT INTO organizations (id, slug, name, created_at, updated_at) VALUES ('org_1', 'org-1', 'Org 1', 0, 0)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at) VALUES ('project_1', 'org_1', 'project-1', 'Project 1', 0, 0)`,
  ]);
  return client;
}

class ApiKeyResolver implements AuthResolver {
  constructor(private readonly capabilities: string[]) {}
  async resolve(): Promise<RequestContext> {
    return {
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'key_smoke',
        apiKeyCapabilities: this.capabilities,
        apiKeyScope: { type: 'project', orgId: ORG_ID, projectId: PROJECT_ID },
        accessState: 'active',
      },
    };
  }
}

async function buildApp(auth: AuthResolver) {
  const client = await bootstrap();
  const stores = createMcpStores({
    metaDb: createMetaDb(client),
    credentialSecretKey: SECRET_KEY,
  });
  const service = createMcpManagementService({
    stores,
    projectOrganizations: {
      resolveOrganizationId: async () => ORG_ID,
    },
  });
  const toolGateway = createNodeMcpToolGateway({
    ...stores,
    pool: {
      async listTools() {
        return [];
      },
      async callTool() {
        return { content: [{ type: 'text', text: 'ok' }], isError: false };
      },
    },
    hostedRegistry: createHostedToolRegistry(),
    guardrail: createMcpGuardrail(),
  });
  const management = createMcpManagementRoutes({ authResolver: auth, service });
  const proxy = createMcpProxyRoutes({ authResolver: auth, toolGateway });
  return { management, proxy, client };
}

describe('MCP HTTP smoke (composition-level)', () => {
  it('rejects unauthenticated management and /mcp/v1 requests', async () => {
    const { management, proxy, client } = await buildApp(new RejectUnauthenticatedAuthResolver());
    const mgmt = await management.request(`/v1/projects/${PROJECT_ID}/mcp/servers`);
    expect(mgmt.status).toBeGreaterThanOrEqual(401);
    expect(mgmt.status).toBeLessThan(500);

    const streamable = await proxy.request('/mcp/v1?mcp=duckduckgo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(streamable.status).toBeGreaterThanOrEqual(401);
    expect(streamable.status).toBeLessThan(500);
    await client.close();
  });

  it('round-trips a management create/list against real stores', async () => {
    const { management, client } = await buildApp(
      new SingleTenantAuthResolver({ organizationId: ORG_ID, projectId: PROJECT_ID }),
    );
    const create = await management.request(`/v1/projects/${PROJECT_ID}/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Acme upstream',
        sourceKind: 'openapi',
        baseUrl: 'https://api.acme.test/mcp',
      }),
    });
    expect(create.status).toBeGreaterThanOrEqual(200);
    expect(create.status).toBeLessThan(300);

    const list = await management.request(`/v1/projects/${PROJECT_ID}/mcp/servers`);
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(Array.isArray(body.servers)).toBe(true);
    expect(body.servers).toHaveLength(1);
    expect(body.servers[0].displayName).toBe('Acme upstream');
    await client.close();
  });

  it('gates /mcp/v1 on the mcp:invoke capability (default-deny)', async () => {
    const { proxy, client } = await buildApp(new ApiKeyResolver([]));
    const res = await proxy.request('/mcp/v1?mcp=duckduckgo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(res.status).toBe(403);
    await client.close();
  });
});
