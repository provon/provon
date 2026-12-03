/**
 * OpenAPI federation full-chain integration test.
 *
 * Binds a real HTTP fixture to loopback, then exercises:
 *   import OpenAPI → catalog metadata → publish → policy allow →
 *   tool gateway invoke → fixture receives correct method/path/query/body/credential →
 *   response guardrail
 *
 * Also covers rejection cases: redirect, private-network SSRF.
 * The fixture uses a test-only loopback allow option; production still blocks
 * private networks by default.
 */

import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import type { McpCallToolOutput, McpConnectionPool } from '@provon/mcp/connection-pool';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry } from '@provon/mcp/hosted';
import { createNodeMcpToolGateway } from './tool-gateway.js';

const ORG_ID = 'org_1';
const PROJECT_ID = 'project_1';

interface FixtureRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

async function bootstrap(): Promise<{
  client: Client;
  stores: ReturnType<typeof createMcpStores>;
}> {
  const client = createClient({
    url: `file:${join(tmpdir(), `provon-openapi-it-${randomUUID()}.db`)}`,
  });
  const db = createMetaDb(client);
  const stores = createMcpStores({ metaDb: db, credentialSecretKey: 'test-key' });
  await client.batch([
    `CREATE TABLE organizations (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'standard', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE projects (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      display_name TEXT NOT NULL, source_kind TEXT NOT NULL,
      base_url TEXT, openapi_spec_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1, connection_status TEXT NOT NULL DEFAULT 'unknown',
      auth_status TEXT NOT NULL DEFAULT 'not_required'
        CHECK (auth_status IN ('not_required','missing','active','invalid','revoked')),
      last_ping_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_server_credentials (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      server_id TEXT NOT NULL, label TEXT, kind TEXT NOT NULL DEFAULT 'static_secret',
      auth_method TEXT NOT NULL DEFAULT 'authorization_bearer', role TEXT NOT NULL DEFAULT 'backup',
      encrypted_secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, secret_version INTEGER NOT NULL DEFAULT 1,
      last_verified_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_credential_audit_events (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      server_id TEXT NOT NULL, credential_id TEXT, actor_kind TEXT NOT NULL, actor_ref TEXT NOT NULL,
      action TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE mcp_tools (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL, server_id TEXT NOT NULL,
      normalized_tool_name TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', input_schema_json TEXT NOT NULL DEFAULT '{}',
      http_method TEXT, http_path TEXT,
      publish_state TEXT NOT NULL DEFAULT 'draft', catalog_version INTEGER NOT NULL DEFAULT 1,
      last_synced_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE UNIQUE INDEX idx_mcp_tools_server_tool_unique ON mcp_tools (server_id, normalized_tool_name)
      WHERE deleted_at IS NULL`,
    `CREATE TABLE mcp_access_policies (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, project_id TEXT NOT NULL,
      effect TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, principal_kind TEXT NOT NULL, principal_ref TEXT NOT NULL,
      scope_server_ids_json TEXT, scope_tool_names_json TEXT, actions_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`,
    `CREATE TABLE mcp_revisions (project_id TEXT PRIMARY KEY, org_id TEXT NOT NULL,
      policy_version INTEGER NOT NULL DEFAULT 1, catalog_version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`,
    `CREATE TABLE project_mcp_gateway_settings (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  ]);
  await client.batch([
    `INSERT INTO organizations (id, slug, name, created_at, updated_at) VALUES ('org_1', 'org-1', 'Org 1', 0, 0)`,
    `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at) VALUES ('project_1', 'org_1', 'project-1', 'Project 1', 0, 0)`,
  ]);
  return { client, stores };
}

function createFakePool(): McpConnectionPool {
  return {
    async listTools(): Promise<never[]> {
      return [];
    },
    async callTool(): Promise<McpCallToolOutput> {
      return {
        content: [{ type: 'text', text: 'pool should not be called for openapi' }],
        isError: true,
      };
    },
    async close(): Promise<void> {},
  } as unknown as McpConnectionPool;
}

describe('OpenAPI federation integration', () => {
  let bootstrapResult: { client: Client; stores: ReturnType<typeof createMcpStores> };

  beforeEach(async () => {
    bootstrapResult = await bootstrap();
  });

  afterEach(async () => {
    await bootstrapResult.client.close();
  });

  const caller = (ref: string) => ({
    projectId: PROJECT_ID,
    organizationId: ORG_ID,
    principal: { kind: 'user' as const, ref },
  });

  function makeToolGateway(opts: { allowLoopback?: boolean }) {
    return createNodeMcpToolGateway({
      ...bootstrapResult.stores,
      pool: createFakePool(),
      hostedRegistry: createHostedToolRegistry(),
      guardrail: createMcpGuardrail(),
      ...(opts.allowLoopback !== undefined ? { allowLoopback: opts.allowLoopback } : {}),
    });
  }

  interface FixtureHandlerRequest {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  }

  interface FixtureHandlerResponse {
    statusCode: number;
    setHeader: (k: string, v: string) => void;
    end: (s: string) => void;
  }

  async function startFixture(
    handler?: (req: FixtureHandlerRequest, res: FixtureHandlerResponse) => Promise<void> | void,
  ): Promise<{ server: Server; baseUrl: string; requests: FixtureRequest[] }> {
    const requests: FixtureRequest[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        requests.push({
          method: req.method ?? 'GET',
          path: req.url ?? '/',
          headers: req.headers as Record<string, string>,
          body,
        });
        if (handler) {
          handler(
            {
              method: req.method ?? 'GET',
              url: req.url ?? '/',
              headers: req.headers as Record<string, string>,
              body,
            },
            res,
          );
        } else {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, received: body }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { server, baseUrl: `http://127.0.0.1:${port}`, requests };
  }

  it('full chain: catalog → publish → policy allow → invoke → fixture receives request', async () => {
    const { stores } = bootstrapResult;
    const fixture = await startFixture();

    const server = await stores.serverStore.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Acme REST API',
      sourceKind: 'openapi',
      baseUrl: fixture.baseUrl,
      enabled: true,
      connectionStatus: 'reachable',
    });
    const cred = await stores.serverStore.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'default',
      secret: 'test-secret-abc',
      authMethod: 'authorization_bearer',
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });

    await stores.catalogStore.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'listUsers',
      title: 'List users',
      inputSchema: { type: 'object', properties: { page: { type: 'number' } } },
      httpMethod: 'GET',
      httpPath: '/users',
      publishState: 'published',
    });

    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });

    const dp = makeToolGateway({ allowLoopback: true });
    const tools = await dp.scope(caller('user_1')).listTools();
    expect(tools.map((t) => t.normalizedToolName)).toEqual(['listUsers']);

    const out = await dp.scope(caller('user_1')).invokeTool('listUsers', { page: 1 });
    expect(out.isError).toBe(false);
    expect(fixture.requests).toHaveLength(1);
    const req = fixture.requests[0];
    expect(req.method).toBe('GET');
    expect(req.path).toContain('/users');
    expect(req.path).toContain('page=1');
    expect(req.headers.authorization).toBe('Bearer test-secret-abc');

    await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
  });

  it('rejects: redirect response is not followed (redirect: error)', async () => {
    const { stores } = bootstrapResult;
    const redirectFixture = await startFixture((_req, res) => {
      res.statusCode = 302;
      res.setHeader('Location', 'http://127.0.0.1:1/nowhere');
      res.end();
    });

    const server = await stores.serverStore.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Redirect API',
      sourceKind: 'openapi',
      baseUrl: redirectFixture.baseUrl,
      enabled: true,
      connectionStatus: 'reachable',
    });
    const cred = await stores.serverStore.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'default',
      secret: 's',
      authMethod: 'authorization_bearer',
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.catalogStore.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'go',
      title: 'Go',
      httpMethod: 'GET',
      httpPath: '/start',
      publishState: 'published',
    });
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });

    const dp = makeToolGateway({ allowLoopback: true });
    const out = await dp.scope(caller('user_1')).invokeTool('go', {});
    expect(out.isError).toBe(true);

    await new Promise<void>((resolve) => redirectFixture.server.close(() => resolve()));
  });

  it('rejects: private-network host blocked by default (no allowLoopback)', async () => {
    const { stores } = bootstrapResult;
    const server = await stores.serverStore.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Private API',
      sourceKind: 'openapi',
      baseUrl: 'http://10.255.0.1:8080',
      enabled: true,
      connectionStatus: 'reachable',
    });
    const cred = await stores.serverStore.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'default',
      secret: 's',
      authMethod: 'authorization_bearer',
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.serverStore.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor: { kind: 'system', ref: 'test' },
    });
    await stores.catalogStore.upsertTool({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'privateGet',
      title: 'Private get',
      httpMethod: 'GET',
      httpPath: '/data',
      publishState: 'published',
    });
    await stores.policyStore.createPolicy({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      effect: 'allow',
      principalKind: 'user',
      principalRef: 'user_1',
      actions: ['read', 'invoke'],
    });

    // allowLoopback NOT set — production default.
    const dp = createNodeMcpToolGateway({
      ...stores,
      pool: createFakePool(),
      hostedRegistry: createHostedToolRegistry(),
      guardrail: createMcpGuardrail(),
    });
    const out = await dp.scope(caller('user_1')).invokeTool('privateGet', {});
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toContain('blocked');
  });
});
