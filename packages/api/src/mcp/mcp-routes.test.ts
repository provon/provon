import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { describe, expect, it, vi } from 'vitest';
import { createMcpManagementRoutes } from './management/routes.js';
import { McpUpstreamTargetError, OpenApiImportError } from './management/service.js';
import type { McpManagementService } from './management-service.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const auth = new SingleTenantAuthResolver({
  organizationId: TEST_ORGANIZATION_ID,
  projectId: TEST_PROJECT_ID,
});

class ApiKeyResolver implements AuthResolver {
  constructor(private readonly capabilities: string[]) {}
  async resolve(): Promise<RequestContext> {
    return {
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'key_1',
        apiKeyCapabilities: this.capabilities,
        apiKeyScope: {
          type: 'project',
          orgId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
        },
        accessState: 'active',
      },
    };
  }
}

class UserResolver implements AuthResolver {
  constructor(private readonly role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER') {}
  async resolve(): Promise<RequestContext> {
    return {
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'user',
        userId: 'user_1',
        workspace: {
          canCreateOrganizations: true,
          organizations: [
            {
              id: TEST_ORGANIZATION_ID,
              role: this.role,
              projects: [{ id: TEST_PROJECT_ID, role: this.role }],
            },
          ],
        },
      },
    };
  }
}

function fakeService(): McpManagementService {
  return {
    listServers: vi.fn(async () => []),
    listTools: vi.fn(async () => []),
    listProjectCatalogTools: vi.fn(async () => ({ tools: [], catalogVersion: 1 })),
    createServer: vi.fn(async () => ({
      id: 'mcp_srv_1',
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
      baseUrl: 'https://example.test',
      openapiSpec: null,
      enabled: true,
      connectionStatus: 'reachable',
      lastPingAt: null,
    })),
    updateServer: vi.fn(),
    deleteServer: vi.fn(async () => true),
    testServer: vi.fn(),
    discoverServer: vi.fn(async () => ({
      reachable: true,
      classification: 'ok',
      message: null,
      tools: [],
    })),
    syncServerCatalog: vi.fn(),
    updateToolPublishState: vi.fn(),
    importOpenApi: vi.fn(),
    listCredentials: vi.fn(async () => []),
    createCredential: vi.fn(async () => ({
      id: 'mcp_cred_1',
      serverId: 'mcp_srv_1',
      label: 'prod',
      kind: 'static_secret',
      authMethod: 'authorization_bearer',
      role: 'backup',
      enabled: true,
      lastVerifiedAt: null,
      createdAt: 1,
    })),
    testCredential: vi.fn(async () => ({ ok: true, classification: 'ok', message: null })),
    pauseCredential: vi.fn(async () => true),
    resumeCredential: vi.fn(async () => true),
    revokeCredential: vi.fn(async () => true),
    promoteCredentialAsPrimary: vi.fn(async () => null),
    listPolicies: vi.fn(async () => []),
    createPolicy: vi.fn(async () => ({
      id: 'mcp_pol_1',
      projectId: TEST_PROJECT_ID,
      effect: 'allow',
      priority: 100,
      principal: { kind: 'user', ref: 'user_1' },
      serverIds: null,
      toolNames: null,
      actions: ['invoke'],
      createdBy: 'user_1',
    })),
    deletePolicy: vi.fn(async () => true),
  };
}

describe('MCP management routes', () => {
  it('is project-scoped: no global (non-:projectId) management route exists', () => {
    const app = createMcpManagementRoutes({ authResolver: auth, service: fakeService() });
    const paths = app.routes.map((r) => r.path);
    for (const path of paths) {
      expect(path.startsWith('/v1/projects/:projectId/mcp/')).toBe(true);
    }
    expect(paths.some((p) => p === '/v1/mcp/servers' || p.startsWith('/v1/mcp'))).toBe(false);
  });

  it('answers 501 when no management service is wired', async () => {
    const app = createMcpManagementRoutes({ authResolver: auth });
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`);
    expect(res.status).toBe(501);
    const body = await res.json();
    expect(body.error.code).toBe('MCP_MANAGEMENT_UNAVAILABLE');
  });

  it('resolves project-scoped list for an authorized (single-tenant) caller', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`);
    expect(res.status).toBe(200);
    expect(service.listServers).toHaveBeenCalledWith(TEST_PROJECT_ID);
  });

  it('serves the read-only project tool catalog to a read-scoped caller', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/tools`);
    expect(res.status).toBe(200);
    expect(service.listProjectCatalogTools).toHaveBeenCalledWith(TEST_PROJECT_ID);
    expect(await res.json()).toEqual({ tools: [], catalogVersion: 1 });
  });

  it('answers 501 for the project tool catalog when no service is wired', async () => {
    const app = createMcpManagementRoutes({ authResolver: auth });
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/tools`);
    expect(res.status).toBe(501);
    expect((await res.json()).error.code).toBe('MCP_MANAGEMENT_UNAVAILABLE');
  });

  it('requires the mcp:manage capability on an api key (default-deny)', async () => {
    const without = createMcpManagementRoutes({
      authResolver: new ApiKeyResolver([]),
      service: fakeService(),
    });
    const denied = await without.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(denied.status).toBe(403);

    const withCap = createMcpManagementRoutes({
      authResolver: new ApiKeyResolver(['mcp:manage']),
      service: fakeService(),
    });
    const allowed = await withCap.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    // Empty body fails validation (displayName required) -> 400, not 403.
    expect(allowed.status).toBe(400);
  });

  it('allows only OWNER and ADMIN users to manage MCP', async () => {
    for (const role of ['MEMBER', 'VIEWER'] as const) {
      const app = createMcpManagementRoutes({
        authResolver: new UserResolver(role),
        service: fakeService(),
      });
      const response = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(403);
    }
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const app = createMcpManagementRoutes({
        authResolver: new UserResolver(role),
        service: fakeService(),
      });
      const response = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(400);
    }
  });

  it('exposes a side-effect-free discovery endpoint that does not write the catalog', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    const res = await app.request(
      `/v1/projects/${TEST_PROJECT_ID}/mcp/servers/mcp_srv_1/discover`,
      { method: 'POST' },
    );
    expect(res.status).toBe(200);
    expect(service.discoverServer).toHaveBeenCalledWith(TEST_PROJECT_ID, 'mcp_srv_1');
    expect(service.syncServerCatalog).not.toHaveBeenCalled();
  });

  it('maps an invalid upstream target to a 400 for create and sync', async () => {
    const service = fakeService();
    vi.mocked(service.createServer).mockRejectedValueOnce(
      new McpUpstreamTargetError('MCP upstream host must use a public IP address'),
    );
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    const create = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Private',
        sourceKind: 'mcp',
        baseUrl: 'http://127.0.0.1:9100',
      }),
    });
    expect(create.status).toBe(400);
    expect((await create.json()).error.code).toBe('MCP_INVALID_UPSTREAM');

    vi.mocked(service.syncServerCatalog).mockRejectedValueOnce(
      new McpUpstreamTargetError('Could not resolve the upstream hostname.'),
    );
    const sync = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/servers/mcp_srv_1/sync`, {
      method: 'POST',
    });
    expect(sync.status).toBe(400);
    expect((await sync.json()).error.code).toBe('MCP_INVALID_UPSTREAM');
  });

  it('rejects a policy create with no actions', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ effect: 'allow', principalKind: 'user', principalRef: 'u1' }),
    });
    expect(res.status).toBe(400);
    expect(service.createPolicy).not.toHaveBeenCalled();
  });

  it('does not accept the manage action on access policies (management is project-scoped, not policy-gated)', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    // `manage` alone is not a valid data-plane action.
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        effect: 'allow',
        principalKind: 'user',
        principalRef: 'u1',
        actions: ['manage'],
      }),
    });
    expect(res.status).toBe(400);
    expect(service.createPolicy).not.toHaveBeenCalled();
  });

  it('rejects a mixed action set containing an illegal action (manage) with 400 and never calls the service', async () => {
    const service = fakeService();
    const app = createMcpManagementRoutes({ authResolver: auth, service });
    // Strict validation: any unknown/illegal action in the array (including
    // alongside valid read/invoke) rejects the whole request — we never silently
    // strip it.
    const res = await app.request(`/v1/projects/${TEST_PROJECT_ID}/mcp/policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        effect: 'allow',
        principalKind: 'user',
        principalRef: 'u1',
        actions: ['read', 'manage', 'invoke'],
      }),
    });
    expect(res.status).toBe(400);
    expect(service.createPolicy).not.toHaveBeenCalled();
  });

  describe('OpenAPI import', () => {
    const importPath = `/v1/projects/${TEST_PROJECT_ID}/mcp/openapi/import`;

    it('requires exactly one of specUrl or specText', async () => {
      const service = fakeService();
      const app = createMcpManagementRoutes({ authResolver: auth, service });

      for (const body of [
        {},
        { specUrl: 'https://example.test/x.yaml', specText: 'openapi: "3.0.0"' },
      ]) {
        const res = await app.request(importPath, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(400);
      }
      expect(service.importOpenApi).not.toHaveBeenCalled();
    });

    it('passes uploaded spec text through to the service', async () => {
      const service = fakeService();
      service.importOpenApi = vi.fn(async () => ({
        server: { id: 'mcp_srv_oai' },
        tools: [],
      }));
      const app = createMcpManagementRoutes({ authResolver: auth, service });

      const res = await app.request(importPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ specText: 'openapi: "3.0.0"\npaths: {}' }),
      });

      expect(res.status).toBe(201);
      expect(service.importOpenApi).toHaveBeenCalledWith(TEST_PROJECT_ID, {
        specUrl: undefined,
        specText: 'openapi: "3.0.0"\npaths: {}',
        displayName: undefined,
      });
    });

    it('maps an invalid spec error from the service to 400', async () => {
      const service = fakeService();
      service.importOpenApi = vi.fn(async () => {
        throw new OpenApiImportError('The file is not an OpenAPI 3 specification.');
      });
      const app = createMcpManagementRoutes({ authResolver: auth, service });

      const res = await app.request(importPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ specText: 'swagger: "2.0"' }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toMatch(/OpenAPI 3/);
    });
  });
});
