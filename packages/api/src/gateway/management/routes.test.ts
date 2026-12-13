import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SingleTenantAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import { testGatewayProviderConnection } from './provider-connection-test.js';
import { createGatewayManagementRoutes, type GatewayManagementRoutesOptions } from './routes.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const DEFAULT_PROJECT_API_PATH = `/v1/projects/${TEST_PROJECT_ID}`;

function createGatewayTestApp(opts: GatewayManagementRoutesOptions): Hono {
  const app = new Hono();
  app.route(
    '/',
    createGatewayManagementRoutes({
      testConnection: testGatewayProviderConnection,
      ...opts,
    }),
  );
  return app;
}

describe('createGatewayManagementRoutes', () => {
  it('serves the project provider capability matrix', async () => {
    const capabilityMatrixResolver = vi.fn(async ({ includeDisabled }) => ({
      generatedAt: 123,
      endpoints: [{ endpoint: 'chat-completions' as const, paths: ['/chat/completions'] }],
      providers: [],
      keys: [
        {
          id: 'target_1',
          provider: 'openai',
          displayName: 'OpenAI primary',
          enabled: true,
          baseUrl: null,
          authType: 'byok' as const,
          priority: 0,
          credentialCount: includeDisabled ? 2 : 1,
          enabledCredentialCount: 1,
          endpoints: [],
          models: [],
        },
      ],
    }));
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      capabilityMatrixResolver,
    });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/capability-matrix?includeDisabled=false`,
      {
        headers: { authorization: 'Bearer provon' },
      },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      generatedAt: 123,
      keys: [{ id: 'target_1', credentialCount: 1 }],
    });
    expect(capabilityMatrixResolver).toHaveBeenCalledWith(
      expect.objectContaining({ includeDisabled: false }),
    );
  });

  it('serves the Gateway provider catalog from the HTTP API', async () => {
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
    });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/gateway/providers`, {
      headers: { authorization: 'Bearer provon' },
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      providers: expect.arrayContaining([
        expect.objectContaining({
          value: 'openai',
          pricingProviders: ['external'],
          models: expect.arrayContaining([expect.objectContaining({ id: 'gpt-5-mini' })]),
        }),
        expect.objectContaining({
          value: 'xai',
          aliases: expect.arrayContaining(['x-ai']),
        }),
      ]),
    });
  });

  it('serves a project model selection manifest', async () => {
    const capabilityMatrixResolver = vi.fn(async () => ({
      generatedAt: 123,
      endpoints: [{ endpoint: 'chat-completions' as const, paths: ['/chat/completions'] }],
      providers: [],
      keys: [
        {
          id: 'target_1',
          provider: 'openai',
          displayName: 'OpenAI primary',
          enabled: true,
          baseUrl: null,
          authType: 'byok' as const,
          priority: 0,
          credentialCount: 1,
          enabledCredentialCount: 1,
          endpoints: [
            {
              endpoint: 'chat-completions' as const,
              status: 'available' as const,
              modelBindingCount: 1,
              features: [],
              sources: ['manual' as const],
            },
          ],
          modelBindings: [
            {
              id: 'binding_1',
              keyId: 'target_1',
              gatewayModelId: 'gpt-5-mini',
              upstreamModelId: 'gpt-5-mini',
              endpointTypes: ['chat-completions' as const],
              features: [],
              metadata: {},
              source: 'manual' as const,
              enabled: true,
              contextWindow: 128_000,
              maxOutputTokens: null,
              pricingProfileId: null,
              lastSyncedAt: null,
            },
          ],
        },
      ],
    }));
    const projectRuntimeResolver = vi.fn(async () => ({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      enabled: true,
      config: { providers: [], autoRouter: { enabled: true } },
      observability: {},
      plugins: [],
      targets: [],
      usagePolicies: [],
      updatedAt: 123,
    }));
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      capabilityMatrixResolver,
      projectRuntimeResolver,
    });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/model-selection?endpoint=chat-completions`,
      {
        headers: { authorization: 'Bearer provon' },
      },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      endpoint: 'chat-completions',
      options: expect.arrayContaining([
        expect.objectContaining({
          value: 'auto',
          status: 'ready',
          source: 'auto-router',
        }),
        expect.objectContaining({
          value: 'openai/gpt-5-mini',
          status: 'ready',
          source: 'provider-key-binding',
        }),
        expect.objectContaining({
          provider: 'anthropic',
          status: 'needs-setup',
        }),
      ]),
    });
  });

  it('serves a single Provider key capability view', async () => {
    const capabilityMatrixResolver = vi.fn(async () => ({
      generatedAt: 123,
      endpoints: [],
      providers: [],
      keys: [
        {
          id: 'target_1',
          provider: 'openai',
          displayName: 'OpenAI primary',
          enabled: true,
          baseUrl: null,
          authType: 'byok' as const,
          priority: 0,
          credentialCount: 1,
          enabledCredentialCount: 1,
          endpoints: [],
          modelBindings: [
            {
              id: 'binding_1',
              keyId: 'target_1',
              gatewayModelId: 'gpt-4o',
              upstreamModelId: 'gpt-4o',
              endpointTypes: ['chat-completions' as const],
              features: ['tool-calling' as const],
              metadata: {},
              source: 'manual' as const,
              enabled: true,
              contextWindow: 128_000,
              maxOutputTokens: null,
              pricingProfileId: null,
              lastSyncedAt: null,
            },
          ],
        },
      ],
    }));
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      capabilityMatrixResolver,
    });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/capabilities`,
      {
        headers: { authorization: 'Bearer provon' },
      },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      key: {
        id: 'target_1',
        modelBindings: [{ gatewayModelId: 'gpt-4o', features: ['tool-calling'] }],
      },
    });
  });

  it('allows public API keys with gateway management capability to create Provider keys', async () => {
    const key = gatewayProviderKeyRecord();
    const providerKeyManager = {
      createKey: vi.fn(async () => key),
      list: vi.fn(async () => [key]),
    } as unknown as GatewayProviderKeyManagementStore;
    const authResolver = new ProjectApiKeyAuthResolver(['gateway:manage']);
    const app = createGatewayTestApp({
      authResolver,
      upstreamResolver: () => null,
      providerKeyManager,
    });

    const res = await app.request('/v1/gateway/provider-keys', {
      method: 'POST',
      headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'openai', displayName: 'OpenAI primary' }),
    });

    expect(res.status).toBe(201);
    expect(authResolver.requestedProjectIds).toEqual([undefined]);
    expect(providerKeyManager.createKey).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
        provider: 'openai',
        displayName: 'OpenAI primary',
      }),
    );
    await expect(res.json()).resolves.toMatchObject({
      key: { id: 'target_1', provider: 'openai', displayName: 'OpenAI primary' },
    });
  });

  it('creates a custom provider with an exact Chat Completions URL', async () => {
    const key = {
      ...gatewayProviderKeyRecord(),
      provider: 'internal-kimi',
      driverId: 'openai-compatible',
      providerKind: 'custom' as const,
    };
    const providerKeyManager = {
      createKey: vi.fn(async () => key),
      list: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([key]),
    } as unknown as GatewayProviderKeyManagementStore;
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      providerKeyManager,
    });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/gateway/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'internal-kimi',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Internal Kimi',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
          endpointBridges: {
            responses: 'chat-completions',
          },
        },
        authScheme: { kind: 'none' },
      }),
    });

    expect(res.status).toBe(201);
    expect(providerKeyManager.createKey).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'internal-kimi',
        driverId: 'openai-compatible',
        providerKind: 'custom',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
          endpointBridges: {
            responses: 'chat-completions',
          },
        },
        authScheme: { kind: 'none' },
      }),
    );
  });

  it('rejects a Responses bridge without a native Chat Completions endpoint', async () => {
    const createKey = vi.fn();
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      providerKeyManager: {
        createKey,
      } as unknown as GatewayProviderKeyManagementStore,
    });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/gateway/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'invalid-bridge',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Invalid bridge',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            embeddings: 'https://models.example/embeddings',
          },
          endpointBridges: {
            responses: 'chat-completions',
          },
        },
        authScheme: { kind: 'none' },
      }),
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: 'GATEWAY_PROVIDER_ENDPOINT_CONFIG_INVALID',
      },
    });
    expect(createKey).not.toHaveBeenCalled();
  });

  it('tests the exact endpoint without appending a protocol path', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ id: 'chatcmpl_test', choices: [] }, { status: 200 }),
    );
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      fetchImpl,
    });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/gateway/providers/test-connection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'internal-kimi',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Internal Kimi',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
        },
        authScheme: { kind: 'bearer' },
        apiKey: 'secret',
        model: 'kimi-2.7-code',
      }),
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      status: 200,
      endpoint: {
        origin: 'https://models.example',
        pathname: '/custom/chat',
      },
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://models.example/custom/chat',
      expect.objectContaining({
        method: 'POST',
        headers: expect.any(Headers),
      }),
    );
  });

  it('reports an upstream config-view model miss separately from invalid credentials', async () => {
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      fetchImpl: async () =>
        Response.json(
          {
            error: {
              message:
                'requested models [kimi-2.7-code] not found in selected config view source=old_tcc generation=4',
              code: '-1002',
            },
          },
          { status: 401 },
        ),
    });

    const res = await app.request(`${DEFAULT_PROJECT_API_PATH}/gateway/providers/test-connection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'internal-kimi',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Internal Kimi',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
        },
        authScheme: { kind: 'bearer' },
        apiKey: 'secret',
        model: 'kimi-2.7-code',
      }),
    });

    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      status: 401,
      errorCategory: 'model_not_found',
    });
  });

  it('updates Provider key enabled state and routing order through project routes', async () => {
    const key = gatewayProviderKeyRecord();
    const updateKey = vi.fn(async () => key);
    const providerKeyManager = {
      updateKey,
      list: vi.fn(async () => [key]),
    } as unknown as GatewayProviderKeyManagementStore;
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      providerKeyManager,
    });

    const enabledResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/enabled`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      },
    );
    const reorderResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/reorder`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderedKeyIds: ['target_2', 'target_1'] }),
      },
    );

    expect(enabledResponse.status).toBe(200);
    expect(reorderResponse.status).toBe(200);
    expect(updateKey).toHaveBeenCalledWith({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      keyId: 'target_1',
      enabled: false,
    });
    expect(updateKey).toHaveBeenCalledWith({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      keyId: 'target_2',
      priority: 0,
    });
    expect(updateKey).toHaveBeenCalledWith({
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      keyId: 'target_1',
      priority: 1,
    });
  });

  it('rejects a non-boolean Provider key enabled state', async () => {
    const updateKey = vi.fn();
    const providerKeyManager = {
      updateKey,
      list: vi.fn(async () => [gatewayProviderKeyRecord()]),
    } as unknown as GatewayProviderKeyManagementStore;
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      upstreamResolver: () => null,
      providerKeyManager,
    });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/enabled`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: 'false' }),
      },
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'GATEWAY_PROVIDER_KEY_ENABLED_REQUIRED' },
    });
    expect(updateKey).not.toHaveBeenCalled();
  });

  it('discovers upstream models for a stored key', async () => {
    const discoverModels = vi.fn(async () => ({
      ok: true,
      status: 200,
      models: [{ id: 'gpt-new', label: 'GPT New' }],
      error: null,
      errorCategory: null,
    }));
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      discoverModels,
    });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/discover-models`,
      { method: 'POST', headers: { authorization: 'Bearer provon' }, body: '{}' },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      models: [{ id: 'gpt-new' }],
    });
    expect(discoverModels).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: TEST_PROJECT_ID, keyId: 'target_1' }),
    );
  });

  it('enables discovered models and rejects an empty list', async () => {
    const enableDiscoveredModels = vi.fn(async () => ({
      ok: true as const,
      enabled: ['gpt-new'],
      materialized: false,
    }));
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      enableDiscoveredModels,
    });

    const ok = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/discover-models/enable`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer provon' },
        body: JSON.stringify({ models: ['gpt-new'], family: 'chat' }),
      },
    );
    expect(ok.status).toBe(200);
    expect(enableDiscoveredModels).toHaveBeenCalledWith(
      expect.objectContaining({ keyId: 'target_1', models: ['gpt-new'], family: 'chat' }),
    );

    const empty = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/discover-models/enable`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer provon' },
        body: JSON.stringify({ models: ['  '] }),
      },
    );
    expect(empty.status).toBe(400);
    await expect(empty.json()).resolves.toMatchObject({
      error: { code: 'GATEWAY_MODEL_DISCOVERY_EMPTY' },
    });
  });

  it('returns 501 for discovery when the deployment did not wire the service', async () => {
    const app = createGatewayTestApp({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
    });

    const res = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/gateway/provider-keys/target_1/discover-models`,
      { method: 'POST', headers: { authorization: 'Bearer provon' }, body: '{}' },
    );
    expect(res.status).toBe(501);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: 'GATEWAY_MODEL_DISCOVERY_UNAVAILABLE' },
    });
  });
});

function gatewayProviderKeyRecord() {
  return {
    id: 'target_1',
    organizationId: TEST_ORGANIZATION_ID,
    projectId: TEST_PROJECT_ID,
    provider: 'openai',
    driverId: 'openai',
    providerKind: 'preset' as const,
    displayName: 'OpenAI primary',
    enabled: true,
    baseUrl: null,
    endpointConfig: null,
    authScheme: null,
    authType: 'byok' as const,
    priority: 0,
    timeoutMs: null,
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    credentials: [],
    modelBindings: [],
  };
}

class ProjectApiKeyAuthResolver implements AuthResolver {
  readonly requestedProjectIds: Array<string | undefined> = [];

  constructor(private readonly capabilities: readonly ApiKeyCapability[]) {}

  async resolve(_request: Request, requestedProjectId?: string): Promise<RequestContext> {
    this.requestedProjectIds.push(requestedProjectId);
    return {
      organizationId: TEST_ORGANIZATION_ID,
      projectId: TEST_PROJECT_ID,
      actor: {
        type: 'api_key',
        apiKeyId: 'api_key_test',
        apiKeyCapabilities: this.capabilities,
        apiKeyScope: {
          type: 'project',
          orgId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
        },
      },
    };
  }
}
