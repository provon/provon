import { describe, expect, it, vi } from 'vitest';
import { intersectEndpointSupport } from '@provon/gateway/providers/model-endpoint-scope';
import { buildGatewayProviderCatalog } from '../catalog/index.js';
import { catalogEndpointsForModelCategory } from '../catalog/model-selection.js';
import {
  createProviderModelDiscoveryService,
  normalizeModelIds,
} from './provider-model-discovery.js';

function makeKey(overrides: Record<string, unknown> = {}) {
  return {
    id: 'key_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    provider: 'openai',
    driverId: 'openai',
    providerKind: 'preset',
    displayName: 'OpenAI',
    enabled: true,
    endpointConfig: null,
    authScheme: { kind: 'bearer' },
    baseUrl: null,
    authType: 'byok',
    priority: 0,
    timeoutMs: null,
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    credentials: [],
    modelBindings: [],
    ...overrides,
  };
}

function makeService(
  key: unknown,
  upsert = vi.fn(async (input: unknown) => ({ id: 'b_1', ...(input as object) })),
) {
  const keyStore = { list: vi.fn(async () => [key]) };
  const managementStore = { upsertModelBinding: upsert };
  const service = createProviderModelDiscoveryService({
    keyStore: keyStore as never,
    managementStore: managementStore as never,
    credentialSecretKey: 'test-secret',
  });
  return { service, upsert, keyStore };
}

describe('normalizeModelIds', () => {
  it('trims, drops empties and de-duplicates case-insensitively', () => {
    expect(normalizeModelIds([' gpt-x ', '', 'GPT-X', 'gpt-y'])).toEqual(['gpt-x', 'gpt-y']);
  });
});

describe('enableModels All→Specific materialization', () => {
  it('materializes catalog models before adding discovered ids for an All-mode key', async () => {
    const key = makeKey();
    const { service, upsert } = makeService(key);

    const result = await service.enableModels({
      organizationId: 'org_1',
      projectId: 'proj_1',
      keyId: 'key_1',
      models: ['gpt-new-2026'],
      family: 'chat',
    });

    expect(result.ok).toBe(true);
    expect(result.materialized).toBe(true);
    expect(result.enabled).toEqual(['gpt-new-2026']);

    const calls = upsert.mock.calls.map((call) => call[0]);
    // Catalog models are materialized as preset_manifest bindings.
    expect(calls.some((input) => input.source === 'preset_manifest')).toBe(true);
    expect(calls.every((input) => input.enabled === true)).toBe(true);
    // The discovered id is added last with chat endpoint scope.
    const last = calls[calls.length - 1]!;
    expect(last.gatewayModelId).toBe('gpt-new-2026');
    expect(last.source).toBe('upstream_sync');
    // Chat scope is the full chat protocol set intersected with the OpenAI
    // driver capabilities (Chat Completions + Responses, no Messages).
    expect(last.endpointTypes).toEqual(['chat-completions', 'responses']);
  });

  it('does not materialize when the key already has an enabled binding', async () => {
    const key = makeKey({
      modelBindings: [
        {
          id: 'b_existing',
          gatewayModelId: 'gpt-6.2-astra',
          normalizedGatewayModelId: 'gpt-6.2-astra',
          enabled: true,
          endpointTypes: ['chat-completions'],
          features: [],
        },
      ],
    });
    const { service, upsert } = makeService(key);

    const result = await service.enableModels({
      organizationId: 'org_1',
      projectId: 'proj_1',
      keyId: 'key_1',
      models: ['gpt-new'],
    });

    expect(result.materialized).toBe(false);
    expect(upsert).toHaveBeenCalledTimes(1);
    const input = upsert.mock.calls[0]![0];
    expect(input.bindingId).toBeUndefined();
    expect(input.gatewayModelId).toBe('gpt-new');
  });

  it('re-enables a disabled existing binding and merges endpoint types', async () => {
    const key = makeKey({
      modelBindings: [
        {
          id: 'b_on',
          gatewayModelId: 'gpt-on',
          normalizedGatewayModelId: 'gpt-on',
          enabled: true,
          endpointTypes: ['chat-completions'],
          features: [],
        },
        {
          id: 'b_old',
          gatewayModelId: 'gpt-old',
          normalizedGatewayModelId: 'gpt-old',
          enabled: false,
          endpointTypes: ['responses'],
          features: [],
        },
      ],
    });
    const { service, upsert } = makeService(key);

    await service.enableModels({
      organizationId: 'org_1',
      projectId: 'proj_1',
      keyId: 'key_1',
      models: ['gpt-old'],
      family: 'chat',
    });

    expect(upsert).toHaveBeenCalledTimes(1);
    const input = upsert.mock.calls[0]![0];
    expect(input.bindingId).toBe('b_old');
    expect(input.enabled).toBe(true);
    expect(input.endpointTypes).toEqual(expect.arrayContaining(['responses', 'chat-completions']));
  });

  it('keeps the full catalog endpoint set when an enabled id overlaps a materialized model', async () => {
    const catalogProvider = buildGatewayProviderCatalog().providers.find(
      (candidate) => candidate.value === 'openai',
    );
    const overlap = catalogProvider?.models.find(
      (model) => catalogEndpointsForModelCategory(model.category).length > 1,
    );
    expect(catalogProvider).toBeDefined();
    expect(overlap).toBeDefined();
    const overlapId = overlap!.id;
    const expectedEndpoints = intersectEndpointSupport(
      catalogEndpointsForModelCategory(overlap!.category),
      catalogProvider?.endpoints,
    );

    // Persisted bindings are the store's source of truth. Each list() returns a
    // fresh snapshot, so the first load stays stale even after materialization.
    const persistedBindings: Array<Record<string, unknown>> = [];
    const upsert = vi.fn(
      async (input: {
        gatewayModelId: string;
        endpointTypes?: string[];
        features?: string[];
        enabled?: boolean;
      }) => {
        const normalized = input.gatewayModelId.trim().toLowerCase();
        const existing = persistedBindings.find(
          (binding) => binding.normalizedGatewayModelId === normalized,
        ) as { id: string } | undefined;
        if (existing) return { id: existing.id };
        const id = `b_${normalized}`;
        persistedBindings.push({
          id,
          gatewayModelId: input.gatewayModelId,
          normalizedGatewayModelId: normalized,
          enabled: input.enabled ?? true,
          endpointTypes: input.endpointTypes ?? [],
          features: input.features ?? [],
        });
        return { id };
      },
    );
    const keyStore = {
      list: vi.fn(async () => [
        {
          id: 'key_1',
          organizationId: 'org_1',
          projectId: 'proj_1',
          provider: 'openai',
          driverId: 'openai',
          credentials: [],
          modelBindings: persistedBindings.map((binding) => ({ ...binding })),
        },
      ]),
    };
    const service = createProviderModelDiscoveryService({
      keyStore: keyStore as never,
      managementStore: { upsertModelBinding: upsert } as never,
      credentialSecretKey: 'test-secret',
    });

    await service.enableModels({
      organizationId: 'org_1',
      projectId: 'proj_1',
      keyId: 'key_1',
      models: [overlapId],
      family: 'chat',
    });

    const overlapWrites = upsert.mock.calls
      .map((call) => call[0])
      .filter((input) => input.gatewayModelId === overlapId);
    const finalWrite = overlapWrites[overlapWrites.length - 1]!;
    // The merge must target the materialized row and retain every catalog endpoint.
    expect(finalWrite.bindingId).toBe(`b_${overlapId.toLowerCase()}`);
    expect(finalWrite.endpointTypes).toEqual(expect.arrayContaining(expectedEndpoints));
    expect(finalWrite.endpointTypes).toContain('chat-completions');
  });

  it('rejects an empty model list', async () => {
    const { service } = makeService(makeKey());
    await expect(
      service.enableModels({
        organizationId: 'org_1',
        projectId: 'proj_1',
        keyId: 'key_1',
        models: ['  '],
      }),
    ).rejects.toMatchObject({ code: 'GATEWAY_MODEL_DISCOVERY_EMPTY', httpStatus: 400 });
  });

  it('throws 404 when the key is outside the project', async () => {
    const { service } = makeService([]);
    await expect(
      service.enableModels({
        organizationId: 'org_1',
        projectId: 'proj_1',
        keyId: 'missing',
        models: ['x'],
      }),
    ).rejects.toMatchObject({ code: 'GATEWAY_PROVIDER_KEY_NOT_FOUND', httpStatus: 404 });
  });
});
