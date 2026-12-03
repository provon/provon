import { describe, expect, it, vi, afterEach } from 'vitest';
import type { McpConnectionPool } from '@provon/mcp/connection-pool';
import type { McpServerRecord as MetaServerRecord } from '@provon/meta-store/mcp/records';
import type { McpStores } from '../mcp-stores.js';
import { createMcpManagementService, OpenApiImportError } from './service.js';

const ORGANIZATION_ID = 'org_1';
const PROJECT_ID = 'project_1';
const SERVER_ID = 'mcp_srv_1';

function persistedServer(overrides: Partial<MetaServerRecord> = {}): MetaServerRecord {
  return {
    id: SERVER_ID,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    displayName: 'Operations MCP',
    sourceKind: 'mcp',
    baseUrl: 'https://ops.provon.dev',
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'unknown',
    lastPingAt: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

function serviceWith(
  resolveHostname: NonNullable<McpConnectionPool['outboundUrlPolicy']>['resolveHostname'],
) {
  const listTools = vi.fn(async () => []);
  const unsealActiveCredential = vi.fn(async () => null);
  const stores = {
    serverStore: {
      getServer: vi.fn(async () => persistedServer()),
      unsealActiveCredential,
    },
  } as unknown as McpStores;
  const connectionPool = {
    listTools,
    callTool: vi.fn(),
    outboundUrlPolicy: { resolveHostname },
  } as unknown as McpConnectionPool;
  return {
    service: createMcpManagementService({
      stores,
      connectionPool,
      projectOrganizations: { resolveOrganizationId: async () => ORGANIZATION_ID },
    }),
    listTools,
    unsealActiveCredential,
  };
}

describe('MCP gateway master switch', () => {
  function gatewayService() {
    const getSettings = vi.fn(async () => null);
    const setEnabled = vi.fn(async (_projectId: string, enabled: boolean) => ({
      projectId: PROJECT_ID,
      enabled,
      createdAt: 1,
      updatedAt: 2,
    }));
    const stores = {
      gatewaySettingsStore: { getSettings, setEnabled },
    } as unknown as McpStores;
    const service = createMcpManagementService({
      stores,
      projectOrganizations: { resolveOrganizationId: async () => ORGANIZATION_ID },
      now: () => 5,
    });
    return { service, getSettings, setEnabled };
  }

  it('defaults to enabled when the project has never toggled the switch', async () => {
    const { service, getSettings } = gatewayService();
    const settings = await service.getGatewaySettings(PROJECT_ID);
    expect(getSettings).toHaveBeenCalledWith(PROJECT_ID);
    expect(settings.enabled).toBe(true);
  });

  it('pause and resume forward the enabled flag to the store', async () => {
    const { service, setEnabled } = gatewayService();
    const paused = await service.setGatewayEnabled(PROJECT_ID, false);
    const resumed = await service.setGatewayEnabled(PROJECT_ID, true);
    expect(setEnabled).toHaveBeenNthCalledWith(1, PROJECT_ID, false);
    expect(setEnabled).toHaveBeenNthCalledWith(2, PROJECT_ID, true);
    expect(paused.enabled).toBe(false);
    expect(resumed.enabled).toBe(true);
  });
});

describe('MCP management service discovery', () => {
  it('returns a network_error result when the upstream hostname cannot be resolved', async () => {
    const dnsError = Object.assign(new Error('getaddrinfo ENOTFOUND ops.provon.dev'), {
      code: 'ENOTFOUND',
    });
    const { service, listTools, unsealActiveCredential } = serviceWith(async () => {
      throw dnsError;
    });

    await expect(service.discoverServer(PROJECT_ID, SERVER_ID)).resolves.toEqual({
      reachable: false,
      classification: 'network_error',
      message:
        'Could not resolve the upstream hostname. Check the server URL and DNS configuration.',
      tools: [],
    });
    expect(unsealActiveCredential).not.toHaveBeenCalled();
    expect(listTools).not.toHaveBeenCalled();
  });

  it('does not misclassify an outbound target policy rejection as a network failure', async () => {
    const { service } = serviceWith(async () => ['127.0.0.1']);

    await expect(service.discoverServer(PROJECT_ID, SERVER_ID)).rejects.toThrow(
      'MCP upstream hostname must resolve only to public IP addresses',
    );
  });
});

function persistedTool(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mcp_tool_1',
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    serverId: SERVER_ID,
    normalizedToolName: 'list_pets',
    title: 'List pets',
    description: '',
    inputSchema: { type: 'object', properties: {} },
    httpMethod: 'GET',
    httpPath: '/pets',
    publishState: 'draft',
    catalogVersion: 1,
    lastSyncedAt: 1,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

function importService() {
  const createServer = vi.fn(async (input: Record<string, unknown>) =>
    persistedServer({
      sourceKind: 'openapi',
      displayName: input.displayName as string,
      baseUrl: (input.baseUrl as string | null) ?? null,
      openapiSpec: input.openapiSpec as Record<string, unknown>,
      connectionStatus: input.baseUrl ? 'reachable' : 'unknown',
    }),
  );
  const upsertTool = vi.fn(async (input: Record<string, unknown>) =>
    persistedTool({
      normalizedToolName: input.normalizedToolName,
      title: input.title,
      httpMethod: input.httpMethod,
      httpPath: input.httpPath,
    }),
  );
  const stores = {
    serverStore: { createServer },
    catalogStore: { upsertTool },
  } as unknown as McpStores;
  const connectionPool = {
    outboundUrlPolicy: {},
  } as unknown as McpConnectionPool;
  return {
    createServer,
    upsertTool,
    service: createMcpManagementService({
      stores,
      connectionPool,
      projectOrganizations: { resolveOrganizationId: async () => ORGANIZATION_ID },
    }),
  };
}

describe('importOpenApi', () => {
  afterEach(() => vi.unstubAllGlobals());

  const YAML_SPEC = `
openapi: 3.0.3
info:
  title: Petstore
  version: 1.0.0
paths:
  /pets:
    get:
      operationId: listPets
      responses:
        '200':
          description: ok
`;

  it('parses an uploaded YAML spec, derives the name from info.title, and creates draft tools', async () => {
    const { service, createServer, upsertTool } = importService();

    const result = await service.importOpenApi(PROJECT_ID, { specText: YAML_SPEC });

    expect(createServer).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Petstore',
        sourceKind: 'openapi',
        connectionStatus: 'unknown',
      }),
    );
    expect(upsertTool).toHaveBeenCalledWith(
      expect.objectContaining({ normalizedToolName: 'listpets', publishState: 'draft' }),
    );
    expect(result.server.displayName).toBe('Petstore');
    expect(result.tools).toHaveLength(1);
    // The OpenAPI HTTP binding survives the persisted-row → domain projection so
    // the Workbench can show how the tool maps onto the upstream API.
    expect(result.tools[0]).toMatchObject({
      normalizedToolName: 'listpets',
      httpMethod: 'GET',
      httpPath: '/pets',
    });
  });

  it('rejects spec text that is not an OpenAPI spec', async () => {
    const { service } = importService();

    await expect(
      service.importOpenApi(PROJECT_ID, { specText: 'not: an openapi spec' }),
    ).rejects.toThrow(OpenApiImportError);
  });

  it('requires a name when neither displayName nor info.title is available', async () => {
    const { service } = importService();

    await expect(
      service.importOpenApi(PROJECT_ID, {
        specText: JSON.stringify({ openapi: '3.0.0', paths: { '/pets': {} } }),
      }),
    ).rejects.toThrow(/name is required/);
  });

  it('downloads a spec URL, follows the SSRF policy, and falls back to the hostname as name', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ openapi: '3.0.0', paths: { '/pets': { get: { responses: {} } } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { service, createServer } = importService();

    const result = await service.importOpenApi(PROJECT_ID, {
      specUrl: 'https://api.example.test/openapi.yaml',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createServer).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: 'api.example.test' }),
    );
    expect(result.server.displayName).toBe('api.example.test');
  });

  it('refuses to download a spec URL that points at a private address', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { service } = importService();

    await expect(
      service.importOpenApi(PROJECT_ID, { specUrl: 'http://127.0.0.1/openapi.json' }),
    ).rejects.toThrow(/public IP|public hostname/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an uploaded spec whose server URL points at a private address', async () => {
    const { service, createServer } = importService();
    const spec = {
      openapi: '3.0.0',
      info: { title: 'Internal API' },
      servers: [{ url: 'http://127.0.0.1:8080' }],
      paths: { '/pets': { get: { responses: {} } } },
    };

    await expect(
      service.importOpenApi(PROJECT_ID, { specText: JSON.stringify(spec) }),
    ).rejects.toThrow(OpenApiImportError);
    expect(createServer).not.toHaveBeenCalled();
  });

  it('requires exactly one import source', async () => {
    const { service } = importService();

    await expect(service.importOpenApi(PROJECT_ID, {})).rejects.toThrow(/exactly one/);
    await expect(
      service.importOpenApi(PROJECT_ID, { specText: YAML_SPEC, specUrl: 'https://example.test' }),
    ).rejects.toThrow(/exactly one/);
  });
});
