import { env } from 'cloudflare:workers';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { createMcpDeployment } from '@provon/api/deployments/mcp';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import {
  createHostedToolRegistry,
  type HostedToolDescriptor,
  type HostedToolRegistry,
} from '@provon/mcp/hosted';
import type { McpToolGateway } from '@provon/api/mcp/tool-gateway';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { CloudflareDurableObjectActorNamespace } from '../platform/durable-object-actor.js';
import {
  createMcpRuntimeStateClient,
  createWorkerMcpConnectionPool,
  createWorkerMcpToolGateway,
} from '../platform/mcp/index.js';
import type { McpRuntimeStateResult } from '../platform/mcp/runtime-state.js';
import type { McpWorkerRuntime } from '../mcp/composition.js';
import { handleMcpRuntimeRequest } from '../mcp/runtime-service.js';
import { createMcpManagementRoutes } from '@provon/api/mcp/management/routes';
import { createMcpManagementService } from '@provon/api/mcp/management/service';
import { CloudflareMcpConnectionPoolClient } from '../platform/mcp/runtime-client.js';
import { setMcpSpanSink } from '../platform/mcp/otel.js';
import type { JsonObject } from '@provon/telemetry-schema/json';

const TEST_ORG_ID = 'org_mcp_test';
const TEST_PROJECT_ID = 'project_mcp_test';
const TEST_API_KEY_ID = 'key_mcp_test';
const RATE_TEST_API_KEY_ID = 'key_mcp_rate_test';
const TEST_CREDENTIAL_SECRET = 'mcp-test-secret';
const PROJECT = `/v1/projects/${TEST_PROJECT_ID}/mcp`;

/**
 * Header-driven auth stub. The only production piece swapped out for this
 * suite: the edge's real AuthJS/OIDC resolver cannot run inside an isolated
 * workerd test. Reads `x-test-capabilities` (comma-separated) so the same
 * suite exercises both the default-deny `mcp:invoke` gate and the allow path.
 */
class TestMcpAuthResolver implements AuthResolver {
  async resolve(request: Request): Promise<RequestContext> {
    const header = request.headers.get('x-test-capabilities') ?? 'mcp:invoke,mcp:manage';
    const capabilities = header
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const apiKeyId = request.headers.get('x-test-api-key-id') ?? TEST_API_KEY_ID;
    return {
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId,
        apiKeyCapabilities: capabilities,
        apiKeyScope: { type: 'project', orgId: TEST_ORG_ID, projectId: TEST_PROJECT_ID },
        accessState: 'active',
      },
    };
  }
}

interface McpStack {
  app: { fetch: (req: Request) => Promise<Response> };
  hostedRegistry: HostedToolRegistry;
  seedTenant: () => Promise<void>;
  resetMcpTables: () => Promise<void>;
}

async function seedTenant(): Promise<void> {
  await env.PROVON_META_DB.prepare(
    `INSERT OR IGNORE INTO organizations (id, slug, name, kind, created_at, updated_at)
     VALUES (?, ?, ?, 'standard', 0, 0)`,
  )
    .bind(TEST_ORG_ID, 'org-mcp-test', 'MCP Test Org')
    .run();
  await env.PROVON_META_DB.prepare(
    `INSERT OR IGNORE INTO projects (id, org_id, slug, name, description, raw_payload_retention_days, archive_enabled, created_at, updated_at)
     VALUES (?, ?, ?, 'MCP Test Project', '', 30, 1, 0, 0)`,
  )
    .bind(TEST_PROJECT_ID, TEST_ORG_ID, 'project-mcp-test')
    .run();
}

async function resetMcpTables(): Promise<void> {
  for (const table of [
    'mcp_access_policies',
    'mcp_tools',
    'mcp_server_credentials',
    'mcp_servers',
    'mcp_revisions',
    'project_mcp_gateway_settings',
  ]) {
    await env.PROVON_META_DB.prepare(`DELETE FROM ${table}`).run();
  }
}

/**
 * Boots the real MCP data plane + API control plane in one test isolate: the
 * `createMcpDeployment` streamable-HTTP ingress, the Worker tool gateway (D1
 * policy/catalog adjudication, guardrail, fetch egress, hosted tools), the
 * project-keyed runtime-state DO, the `/_internal` RPC surface, and the
 * management routes reached over an in-isolate service-binding client.
 *
 * This function stays non-exported so wiring exists only for this file's six
 * call sites and is never imported by another test file.
 */
function buildFullStack(opts: { rateLimit?: number } = {}): McpStack {
  const db = createWorkerMetaDb(env);
  const stores = createMcpStores({ metaDb: db, credentialSecretKey: TEST_CREDENTIAL_SECRET });

  const pool = createWorkerMcpConnectionPool();
  const hosted = createHostedToolRegistry();
  // Deterministic in-edge tool used as the stable anchor for data-plane
  // worker tests (list/call/version/rate assertions). It deliberately uses the
  // built-in `web_search` name so `?mcp=duckduckgo` addresses it.
  const testHostedDescriptor: HostedToolDescriptor = {
    name: 'web_search',
    title: 'Test hosted tool',
    description: 'A deterministic hosted tool used by the worker test suite.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    defaultAllow: true,
  };
  hosted.register(testHostedDescriptor, async () => ({
    content: [{ type: 'text', text: 'test-hosted-ok' }],
    isError: false,
  }));

  const actor = new CloudflareDurableObjectActorNamespace<{ op: string }, McpRuntimeStateResult>(
    env.PROVON_MCP_RUNTIME_STATE,
    'mcp-runtime-state',
  );
  const runtimeState = createMcpRuntimeStateClient({
    dispatch: (key, op) => actor.dispatch(key, op as { op: string }),
  });

  const toolGateway: McpToolGateway = createWorkerMcpToolGateway({
    ...stores,
    pool,
    hostedRegistry: hosted,
    guardrail: createMcpGuardrail(),
    runtimeState,
    // The only way for a Worker test to reach a loopback OpenAPI fixture.
    allowLoopback: true,
    ...(opts.rateLimit !== undefined ? { rateLimit: opts.rateLimit } : {}),
  });

  const deployment = createMcpDeployment({
    deploymentTarget: 'worker',
    config: { version: 'test-worker' },
    authResolver: new TestMcpAuthResolver(),
    toolGateway,
    allowedHosts: ['api.test', 'mcp.test', 'localhost', '127.0.0.1'],
  });
  const runtime: McpWorkerRuntime = { deployment, pool, toolGateway };

  // Control plane: the in-isolate binding stands in for PROVON_MCP.
  const connectionPool = new CloudflareMcpConnectionPoolClient({
    fetch: async (request: Request) => runtime.deployment.app.fetch(request),
  });
  const service = createMcpManagementService({
    stores,
    projectOrganizations: { resolveOrganizationId: async () => TEST_ORG_ID },
    connectionPool,
  });
  const managementApp = createMcpManagementRoutes({
    authResolver: new TestMcpAuthResolver(),
    service,
  });

  const app = {
    async fetch(req: Request): Promise<Response> {
      const path = new URL(req.url).pathname;
      if (path === '/v1' || path.startsWith('/_internal/')) {
        if (path.startsWith('/_internal/')) return handleMcpRuntimeRequest(req, runtime);
        return deployment.app.fetch(req);
      }
      return managementApp.fetch(req);
    },
  };

  return { app, hostedRegistry: hosted, seedTenant, resetMcpTables };
}

/** Send one JSON-RPC body to the real Streamable-HTTP ingress. */
async function rpc(
  app: { fetch: (req: Request) => Promise<Response> },
  body: unknown,
  opts: { capabilities?: string; mcp?: string; apiKeyId?: string } = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    host: 'mcp.test',
  };
  if (opts.capabilities !== undefined) headers['x-test-capabilities'] = opts.capabilities;
  if (opts.apiKeyId !== undefined) headers['x-test-api-key-id'] = opts.apiKeyId;
  const res = await app.fetch(
    new Request(`https://mcp.test/v1?mcp=${encodeURIComponent(opts.mcp ?? 'duckduckgo')}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  // The SDK answers in SSE form (data: {...} blocks) when the client accepts
  // text/event-stream; pick the block that carries a JSON-RPC result/error for
  // our id (not a notification) and normalize for assertions.
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim());
  if (dataLines.length > 0) {
    const parsed = dataLines.map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    });
    const ours = parsed.find((m) => m && typeof m.id !== 'undefined') ?? parsed[parsed.length - 1];
    return { status: res.status, json: ours };
  }
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function mgmt(
  app: { fetch: (req: Request) => Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ status: number; json: any }> {
  const res = await app.fetch(
    new Request(`https://api.test${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        host: 'api.test',
        'x-test-capabilities': 'mcp:invoke,mcp:manage',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe('MCP /v1 real Worker smoke (workerd)', () => {
  let capturedSpans: JsonObject[];

  beforeEach(async () => {
    capturedSpans = [];
    setMcpSpanSink((attrs) => capturedSpans.push(attrs));
  });

  afterEach(() => {
    setMcpSpanSink(null);
    vi.unstubAllGlobals();
  });

  it('rejects a call without mcp:invoke (default-deny capability gate)', async () => {
    const stack = buildFullStack();
    await seedTenant();
    await resetMcpTables();

    const res = await rpc(
      stack.app,
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { capabilities: '' },
    );
    expect(res.status).toBe(403);
    await resetMcpTables();
  });

  it('runs a full Streamable-HTTP initialize → tools/list → hosted tools/call exchange', async () => {
    const stack = buildFullStack();
    await seedTenant();
    await resetMcpTables();

    // Allow the api_key to read + invoke via a real persisted policy.
    await mgmt(stack.app, 'POST', `${PROJECT}/policies`, {
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      actions: ['read', 'invoke'],
    });

    const init = await rpc(stack.app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'provon-test', version: '1.0.0' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.json.result.serverInfo.name).toBe('provon-mcp');

    // notifications/initialized (no id).
    await rpc(stack.app, { jsonrpc: '2.0', method: 'notifications/initialized' });

    const list = await rpc(stack.app, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.status).toBe(200);
    const names = (list.json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain('web_search');

    const call = await rpc(stack.app, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'web_search', arguments: {} },
    });
    expect(call.status).toBe(200);
    expect(call.json.result.isError).not.toBe(true);
    expect(call.json.result.content[0].text).toContain('test-hosted-ok');

    // OTel: the call span carries bounded attributes and never args/secret.
    const callSpan = capturedSpans.find((s) => s['mcp.method'] === 'tools/call');
    expect(callSpan).toBeDefined();
    expect(callSpan).toMatchObject({
      'mcp.project.id': TEST_PROJECT_ID,
      'mcp.principal.kind': 'api_key',
      'mcp.tool.name': 'web_search',
      'mcp.outcome': 'ok',
    });
    expect(typeof callSpan!['mcp.policy.version']).toBe('number');
    expect(typeof callSpan!['mcp.catalog.version']).toBe('number');
    // No args / content / secret leaked onto the span.
    const serialized = JSON.stringify(callSpan);
    expect(serialized).not.toContain('arguments');
    expect(serialized).not.toContain('secret');

    await resetMcpTables();
  });

  it('OpenAPI import → publish → policy allow → tools/call over a mocked upstream fetch', async () => {
    const stack = buildFullStack();
    await seedTenant();
    await resetMcpTables();

    // Mock the egress fetch so the OpenAPI executor sees a 200 JSON response.
    const outgoing: { url: string; method: string; auth?: string }[] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers as HeadersInit);
      outgoing.push({
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        auth: headers.get('authorization') ?? undefined,
      });
      return new Response(JSON.stringify({ hello: 'world' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const spec = {
      openapi: '3.0.0',
      info: { title: 'Acme', version: '1.0.0' },
      servers: [{ url: 'https://acme.test/api' }],
      paths: {
        '/hello': {
          get: {
            operationId: 'getHello',
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };

    // Import via the real management route → creates an OpenAPI server + tools.
    const imported = await mgmt(stack.app, 'POST', `${PROJECT}/openapi/import`, {
      specText: JSON.stringify(spec),
    });
    expect(imported.status).toBe(201);
    const toolName = imported.json.tools[0].normalizedToolName;
    expect(toolName).toBe('gethello');

    // Attach a static credential. New credentials are backups: they must be
    // isolation-tested (the mock GET returns 200) and promoted before they can
    // serve traffic.
    const created = await mgmt(
      stack.app,
      'POST',
      `${PROJECT}/servers/${imported.json.server.id}/credentials`,
      {
        label: 'prod',
        secret: 'sk-test-secret',
        authMethod: 'authorization_bearer',
      },
    );
    expect(created.status).toBe(201);
    const credentialId = created.json.credential.id;
    const tested = await mgmt(
      stack.app,
      'POST',
      `${PROJECT}/servers/${imported.json.server.id}/credentials/${credentialId}/test`,
    );
    expect(tested.status).toBe(200);
    expect(tested.json.ok).toBe(true);
    const promoted = await mgmt(
      stack.app,
      'POST',
      `${PROJECT}/servers/${imported.json.server.id}/credentials/${credentialId}/promote`,
    );
    expect(promoted.status).toBe(200);

    // Imported tools start as drafts; publish them before they are invocable.
    await mgmt(
      stack.app,
      'PATCH',
      `${PROJECT}/servers/${imported.json.server.id}/tools/${imported.json.tools[0].id}`,
      { publishState: 'published' },
    );

    // The import itself seeds connectionStatus `reachable` because the OpenAPI
    // spec resolves a base URL (no live handshake is required). No DB cheat here.

    // Allow the api_key to invoke.
    await mgmt(stack.app, 'POST', `${PROJECT}/policies`, {
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      actions: ['read', 'invoke'],
    });

    const call = await rpc(
      stack.app,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: toolName, arguments: {} },
      },
      { mcp: imported.json.server.id },
    );
    expect(call.status).toBe(200);
    expect(call.json.result.isError).not.toBe(true);

    // The credential test itself issued a probe GET; the final entry is the
    // actual tool invocation to the OpenAPI host with the sealed credential.
    const invokeRequest = outgoing[outgoing.length - 1];
    expect(invokeRequest).toBeDefined();
    expect(invokeRequest!.url).toContain('acme.test/api/hello');
    expect(invokeRequest!.auth).toBe('Bearer sk-test-secret');

    await resetMcpTables();
  });

  it('re-adopts a snapshot when the catalog version changes between requests (version invalidation)', async () => {
    const stack = buildFullStack();
    await seedTenant();
    await resetMcpTables();

    await mgmt(stack.app, 'POST', `${PROJECT}/policies`, {
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      actions: ['read', 'invoke'],
    });

    await rpc(stack.app, { jsonrpc: '2.0', id: 1, method: 'tools/list' });

    // Advance the catalog revision so the DO snapshot at v1 is stale.
    await env.PROVON_META_DB.prepare(
      `UPDATE mcp_revisions SET catalog_version = 2 WHERE project_id = ?`,
    )
      .bind(TEST_PROJECT_ID)
      .run();

    // The next list must re-adopt the snapshot at the new catalog version
    // without an error, and the hosted tool stays visible.
    const list = await rpc(stack.app, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.status).toBe(200);
    const names = (list.json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain('web_search');

    await resetMcpTables();
  });

  it('enforces cross-request fixed-window rate limiting via the project-keyed DO', async () => {
    // Harness with a tiny per-(principal,tool) limit of 1.
    const stack = buildFullStack({ rateLimit: 1 });
    await seedTenant();
    await resetMcpTables();

    // Use a dedicated principal so the DO rate bucket cannot be contaminated by
    // earlier tests that already invoked the shared hosted tool.
    await mgmt(stack.app, 'POST', `${PROJECT}/policies`, {
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: RATE_TEST_API_KEY_ID,
      actions: ['read', 'invoke'],
    });

    const first = await rpc(
      stack.app,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'web_search', arguments: {} },
      },
      { apiKeyId: RATE_TEST_API_KEY_ID },
    );
    expect(first.json.result.isError).not.toBe(true);

    // Second call in the same window is rate-limited; the bucket lives in the DO,
    // not a process map, so it carries across two independent fetch() invocations.
    const second = await rpc(
      stack.app,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'web_search', arguments: {} },
      },
      { apiKeyId: RATE_TEST_API_KEY_ID },
    );
    expect(second.json.result.isError).toBe(true);
    expect(JSON.stringify(second.json.result.content)).toContain('Rate limit');

    await resetMcpTables();
  });

  it('pauses the project MCP gateway: proxy returns 503 and the internal enabled flag is false', async () => {
    const stack = buildFullStack();
    await seedTenant();
    await resetMcpTables();

    // Allow the api_key so the only gate left is the master switch.
    await mgmt(stack.app, 'POST', `${PROJECT}/policies`, {
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      actions: ['read', 'invoke'],
    });

    // Query the internal enabled path: on by default.
    const internalCaller = {
      projectId: TEST_PROJECT_ID,
      organizationId: TEST_ORG_ID,
      principal: { kind: 'api_key', ref: TEST_API_KEY_ID },
    };
    const enabledBefore = await stack.app.fetch(
      new Request('https://api.test/_internal/mcp/tools/enabled', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'api.test' },
        body: JSON.stringify({ caller: internalCaller }),
      }),
    );
    expect(((await enabledBefore.json()) as { enabled: boolean }).enabled).toBe(true);

    // Pause the gateway via the management route.
    const pause = await mgmt(stack.app, 'POST', `${PROJECT}/pause`);
    expect(pause.status).toBe(200);
    expect(pause.json.settings.enabled).toBe(false);

    // The external ingress (including initialize) now refuses with 503.
    const blocked = await rpc(stack.app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
    });
    expect(blocked.status).toBe(503);
    expect(blocked.json.error.code).toBe('MCP_PAUSED');

    // The internal enabled flag flips to false.
    const enabledAfter = await stack.app.fetch(
      new Request('https://api.test/_internal/mcp/tools/enabled', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'api.test' },
        body: JSON.stringify({ caller: internalCaller }),
      }),
    );
    expect(((await enabledAfter.json()) as { enabled: boolean }).enabled).toBe(false);

    // Resume restores service.
    const resume = await mgmt(stack.app, 'POST', `${PROJECT}/resume`);
    expect(resume.status).toBe(200);
    expect(resume.json.settings.enabled).toBe(true);
    const init = await rpc(stack.app, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
    });
    expect(init.status).toBe(200);

    await resetMcpTables();
  });
});
