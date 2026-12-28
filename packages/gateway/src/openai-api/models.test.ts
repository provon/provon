import { describe, expect, it } from 'vitest';
import { buildOpenAIModelList, findOpenAIModel } from './models.js';
import { createGatewayProviderRegistry } from '../providers/registry.js';
import { createProvonProviderManifest } from '../providers/provon/manifest.js';
import type { GatewayProjectRuntimeSnapshot } from '../routing/types.js';

const registry = createGatewayProviderRegistry([
  {
    id: 'provider-driver',
    manifest: {
      provider: 'openai-compatible',
      displayName: 'Provider Driver',
      defaultBaseUrl: 'https://example.com/v1',
      openAICompatible: true,
      modelPatterns: [],
      authScheme: { kind: 'bearer' },
      priority: 1,
      capabilities: {
        endpoints: [
          {
            endpoint: 'chat-completions',
            paths: ['/v1/chat/completions'],
            translated: false,
          },
        ],
        features: [],
      },
      catalog: {
        exampleModel: 'catalog-a',
        models: [
          { id: 'catalog-a', label: 'Catalog A' },
          { id: 'catalog-b', label: 'Catalog B' },
        ],
      },
    },
    adapter: {
      path: () => '/chat/completions',
      body: (input) => input.bodyText,
      mapResponse: async (response) => response,
      responseShape: () => 'openai',
    },
  },
]);

describe('OpenAI Models API projection', () => {
  it('lists enabled explicit model bindings using Gateway model ids', () => {
    const list = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({
        config: { providers: [], autoRouter: { enabled: false } },
        targets: [
          target({
            provider: 'provider-alias',
            driverId: 'openai-compatible',
            modelBindings: [
              binding('model-a'),
              binding('provider-alias/model-b'),
              { ...binding('disabled'), enabled: false },
            ],
          }),
        ],
      }),
    });

    expect(list).toEqual({
      object: 'list',
      data: [
        { id: 'provider-alias/model-a', object: 'model', created: 0, owned_by: 'provider-alias' },
        { id: 'provider-alias/model-b', object: 'model', created: 0, owned_by: 'provider-alias' },
      ],
    });
  });

  it('falls back to the driver catalog only when no explicit bindings exist', () => {
    const list = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({ targets: [target()] }),
    });

    expect(list.data.map((model) => model.id)).toEqual([
      'provider-alias/catalog-a',
      'provider-alias/catalog-b',
    ]);
  });

  it('omits unroutable targets and exposes the auto-router only when another model exists', () => {
    const list = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({
        config: { providers: [], autoRouter: { enabled: true } },
        targets: [
          target({ id: 'disabled', enabled: false }),
          target({ id: 'missing-credential', credentials: [] }),
          target({
            id: 'anonymous',
            authScheme: { kind: 'none' },
            credentials: [],
            modelBindings: [binding('anonymous-model')],
          }),
        ],
      }),
    });

    expect(list.data.map((model) => model.id)).toEqual(['auto', 'provider-alias/anonymous-model']);
  });

  it('includes plain model ids exposed by project model policies', () => {
    const list = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({
        config: {
          providers: [],
          modelPolicies: [
            {
              id: 'project-default',
              modelPattern: 'project-default',
              primary: { provider: 'provider-alias', targetId: 'target_1' },
            },
          ],
        },
        targets: [target()],
      }),
    });

    expect(list.data).toContainEqual({
      id: 'project-default',
      object: 'model',
      created: 0,
      owned_by: 'provon',
    });
  });

  it('returns an empty list for a disabled project and finds models case-insensitively', () => {
    const disabled = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({ enabled: false, targets: [target()] }),
    });
    expect(disabled).toEqual({ object: 'list', data: [] });

    const enabled = buildOpenAIModelList({
      providerRegistry: registry,
      runtimeSnapshot: runtimeSnapshot({ targets: [target()] }),
    });
    expect(findOpenAIModel(enabled, 'PROVIDER-ALIAS/CATALOG-A')?.id).toBe(
      'provider-alias/catalog-a',
    );
    expect(findOpenAIModel(enabled, 'missing')).toBeNull();
  });

  it('lists operator-managed official catalog models without project targets or credentials', () => {
    const officialRegistry = createGatewayProviderRegistry([
      ...registry.drivers,
      {
        id: 'provon',
        manifest: createProvonProviderManifest(['provon/deepseek-flash']),
        adapter: registry.drivers[0]!.adapter,
      },
    ]);

    const list = buildOpenAIModelList({
      providerRegistry: officialRegistry,
      runtimeSnapshot: runtimeSnapshot({
        targets: [],
        config: { providers: [], autoRouter: { enabled: true } },
      }),
    });

    expect(list.data.map((model) => model.id)).toEqual(['provon/deepseek-flash']);
    expect(list.data.every((model) => model.owned_by === 'provon')).toBe(true);
  });
});

function runtimeSnapshot(
  overrides: Partial<GatewayProjectRuntimeSnapshot> = {},
): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: 1,
    ...overrides,
  };
}

function target(
  overrides: Partial<GatewayProjectRuntimeSnapshot['targets'][number]> = {},
): GatewayProjectRuntimeSnapshot['targets'][number] {
  return {
    id: 'target_1',
    provider: 'provider-alias',
    driverId: 'openai-compatible',
    providerKind: 'preset',
    displayName: 'Provider Alias',
    enabled: true,
    authType: 'byok',
    baseUrl: 'https://example.com/v1',
    endpointConfig: null,
    authScheme: { kind: 'bearer' },
    headerOverrides: {},
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    timeoutMs: null,
    priority: 1,
    modelBindings: [],
    credentials: [
      {
        id: 'credential_1',
        encryptedSecret: 'secret',
        enabled: true,
        priority: 1,
        updatedAt: 1,
      },
    ],
    updatedAt: 1,
    ...overrides,
  };
}

function binding(
  gatewayModelId: string,
): GatewayProjectRuntimeSnapshot['targets'][number]['modelBindings'][number] {
  return {
    id: `binding:${gatewayModelId}`,
    gatewayModelId,
    normalizedGatewayModelId: gatewayModelId,
    upstreamModelId: gatewayModelId,
    normalizedUpstreamModelId: gatewayModelId,
    endpointTypes: [],
    features: [],
    source: 'manual',
    enabled: true,
    contextWindow: null,
  };
}
