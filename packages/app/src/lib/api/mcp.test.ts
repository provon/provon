import { describe, expect, it } from 'vitest';
import {
  createMcpCredential,
  createMcpPolicy,
  createMcpServer,
  deleteMcpCredential,
  deleteMcpPolicy,
  deleteMcpServer,
  discoverMcpServer,
  importMcpOpenApi,
  listMcpCredentials,
  listMcpPolicies,
  listMcpServers,
  listMcpTools,
  listProjectMcpTools,
  pauseMcpCredential,
  promoteMcpCredential,
  resumeMcpCredential,
  syncMcpServerCatalog,
  testMcpCredential,
  testMcpServer,
  updateMcpServer,
  updateMcpToolPublishState,
} from './mcp';
import { ApiClient } from './client';

interface CapturedCall {
  url: string;
  init?: RequestInit;
}

function capturingClient(handler: (call: CapturedCall) => Response): {
  client: ApiClient;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;

  return { client: new ApiClient({ fetch, projectId: 'project_1', baseUrl: '/v1' }), calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('MCP management api client', () => {
  it('lists servers through the project-scoped envelope', async () => {
    const { client, calls } = capturingClient((call) => {
      expect(call.init?.method).toBe('GET');
      return jsonResponse({ servers: [{ id: 'mcp_srv_1', displayName: 'Upstream' }] });
    });

    const servers = await listMcpServers(client);

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/servers');
    expect(servers).toHaveLength(1);
    expect(servers[0]?.displayName).toBe('Upstream');
  });

  it('creates a server with the request body and unwraps the server', async () => {
    const { client, calls } = capturingClient((call) => {
      expect(call.init?.method).toBe('POST');
      return jsonResponse({ server: { id: 'mcp_srv_2', displayName: 'New' } }, 201);
    });

    const server = await createMcpServer(client, {
      displayName: 'New',
      sourceKind: 'mcp',
      baseUrl: 'https://upstream.example/mcp',
      openapiSpec: null,
      enabled: true,
    });

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/servers');
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({
        displayName: 'New',
        sourceKind: 'mcp',
        baseUrl: 'https://upstream.example/mcp',
        openapiSpec: null,
        enabled: true,
      }),
    );
    expect(server.id).toBe('mcp_srv_2');
  });

  it('patches, deletes, tests and syncs a server by encoded id', async () => {
    const { client, calls } = capturingClient((call) =>
      call.url.endsWith('/test')
        ? jsonResponse({ ok: true, connectionStatus: 'reachable', message: null, toolCount: 3 })
        : call.url.endsWith('/sync')
          ? jsonResponse({ catalogVersion: 2, tools: [], archivedTools: [] })
          : call.init?.method === 'PATCH'
            ? jsonResponse({ server: { id: 'mcp_srv_3', displayName: 'Renamed' } })
            : new Response(null, { status: 204 }),
    );

    await updateMcpServer(client, 'mcp_srv_3', { displayName: 'Renamed', enabled: false });
    await testMcpServer(client, 'mcp_srv_3');
    const sync = await syncMcpServerCatalog(client, 'mcp_srv_3');
    await deleteMcpServer(client, 'mcp_srv_3');

    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      'PATCH /v1/projects/project_1/mcp/servers/mcp_srv_3',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/test',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/sync',
      'DELETE /v1/projects/project_1/mcp/servers/mcp_srv_3',
    ]);
    expect(JSON.parse(calls[0]?.init?.body ?? '{}')).toEqual({
      displayName: 'Renamed',
      enabled: false,
    });
    expect(sync.catalogVersion).toBe(2);
  });

  it('toggles tool publish state at the nested tool route', async () => {
    const { client, calls } = capturingClient(() =>
      jsonResponse({ tool: { id: 'mcp_tool_1', publishState: 'published' } }),
    );

    const tool = await updateMcpToolPublishState(client, 'mcp_srv_3', 'mcp_tool_1', 'published');

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_3/tools/mcp_tool_1');
    expect(calls[0]?.init?.method).toBe('PATCH');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ publishState: 'published' }));
    expect(tool.publishState).toBe('published');
  });

  it('lists a server’s cataloged tools via GET', async () => {
    const { client, calls } = capturingClient((call) => {
      expect(call.init?.method).toBe('GET');
      return jsonResponse({ tools: [{ id: 'mcp_tool_1', normalizedToolName: 'get_pet' }] });
    });

    const tools = await listMcpTools(client, 'mcp_srv_3');

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/servers/mcp_srv_3/tools');
    expect(tools[0]?.normalizedToolName).toBe('get_pet');
  });

  it('lists the project-wide tool catalog via GET /mcp/tools and unwraps the rows', async () => {
    const { client, calls } = capturingClient((call) => {
      expect(call.init?.method).toBe('GET');
      return jsonResponse({
        catalogVersion: 3,
        tools: [
          {
            id: 'hosted:now',
            origin: 'hosted',
            serverId: null,
            normalizedToolName: 'now',
            title: 'Now',
            description: '',
            publishState: 'published',
            connection: null,
            availability: { state: 'available' },
          },
          {
            id: 'mcp_tool_fed',
            origin: 'federation',
            serverId: 'mcp_srv_3',
            normalizedToolName: 'get_pet',
            title: 'Get a pet',
            description: '',
            publishState: 'published',
            connection: {
              serverId: 'mcp_srv_3',
              displayName: 'Upstream',
              sourceKind: 'mcp',
              connectionStatus: 'reachable',
              enabled: true,
            },
            availability: { state: 'available' },
          },
        ],
      });
    });

    const tools = await listProjectMcpTools(client);

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/tools');
    expect(tools).toHaveLength(2);
    expect(tools[0]?.origin).toBe('hosted');
    expect(tools[1]?.connection?.displayName).toBe('Upstream');
    expect(tools[1]?.availability).toEqual({ state: 'available' });
  });

  it('imports an OpenAPI spec at the dedicated route', async () => {
    const { client, calls } = capturingClient((call) => {
      expect(call.init?.method).toBe('POST');
      return jsonResponse({ server: { id: 'mcp_srv_openapi' }, tools: [] }, 201);
    });

    const result = await importMcpOpenApi(client, {
      specText: 'openapi: "3.0.0"\npaths: {}',
    });

    expect(calls[0]?.url).toBe('/v1/projects/project_1/mcp/openapi/import');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ specText: 'openapi: "3.0.0"\npaths: {}' }));
    expect(result.server.id).toBe('mcp_srv_openapi');
  });

  it('lists, creates and deletes credentials under a server', async () => {
    const { client, calls } = capturingClient((call) =>
      call.init?.method === 'GET'
        ? jsonResponse({ credentials: [{ id: 'mcp_cred_1', label: 'Prod key' }] })
        : call.init?.method === 'POST'
          ? jsonResponse({ credential: { id: 'mcp_cred_2', label: 'New key' } }, 201)
          : new Response(null, { status: 204 }),
    );

    const credentials = await listMcpCredentials(client, 'mcp_srv_3');
    const created = await createMcpCredential(client, 'mcp_srv_3', {
      label: 'New key',
      secret: 'shh',
      authMethod: 'authorization_bearer',
      enabled: true,
    });
    await deleteMcpCredential(client, 'mcp_srv_3', 'mcp_cred_2');

    expect(credentials[0]?.label).toBe('Prod key');
    expect(created.id).toBe('mcp_cred_2');
    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      'GET /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials',
      'DELETE /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials/mcp_cred_2',
    ]);
  });

  it('wires the credential test/pause/resume/promote and discovery routes', async () => {
    const { client, calls } = capturingClient((call) =>
      call.init?.method === 'POST'
        ? jsonResponse(
            call.url.endsWith('/test')
              ? { ok: true, classification: 'reachable', message: null }
              : call.url.endsWith('/promote')
                ? { credential: { id: 'mcp_cred_2', label: 'New key' } }
                : call.url.endsWith('/discover')
                  ? { reachable: true, classification: 'reachable', message: null, tools: [] }
                  : null,
          )
        : new Response(null, { status: 204 }),
    );

    await testMcpCredential(client, 'mcp_srv_3', 'mcp_cred_2');
    await pauseMcpCredential(client, 'mcp_srv_3', 'mcp_cred_2');
    await resumeMcpCredential(client, 'mcp_srv_3', 'mcp_cred_2');
    await promoteMcpCredential(client, 'mcp_srv_3', 'mcp_cred_2');
    await discoverMcpServer(client, 'mcp_srv_3');

    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials/mcp_cred_2/test',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials/mcp_cred_2/pause',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials/mcp_cred_2/resume',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/credentials/mcp_cred_2/promote',
      'POST /v1/projects/project_1/mcp/servers/mcp_srv_3/discover',
    ]);
  });

  it('lists, creates and deletes access policies', async () => {
    const { client, calls } = capturingClient((call) =>
      call.init?.method === 'GET'
        ? jsonResponse({ policies: [{ id: 'mcp_pol_1', effect: 'allow' }] })
        : call.init?.method === 'POST'
          ? jsonResponse({ policy: { id: 'mcp_pol_2', effect: 'deny' } }, 201)
          : new Response(null, { status: 204 }),
    );

    const policies = await listMcpPolicies(client);
    const created = await createMcpPolicy(client, {
      effect: 'deny',
      priority: 1,
      principal: { kind: 'user', ref: 'user_1' },
      serverIds: null,
      toolNames: null,
      actions: ['read'],
    });
    await deleteMcpPolicy(client, 'mcp_pol_2');

    expect(policies[0]?.id).toBe('mcp_pol_1');
    expect(created.id).toBe('mcp_pol_2');
    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      'GET /v1/projects/project_1/mcp/policies',
      'POST /v1/projects/project_1/mcp/policies',
      'DELETE /v1/projects/project_1/mcp/policies/mcp_pol_2',
    ]);
  });
});
