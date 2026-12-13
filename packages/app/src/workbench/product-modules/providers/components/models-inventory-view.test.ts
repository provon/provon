import { describe, expect, it } from 'vitest';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { ModelPrice } from '@provon/model-pricing/types';
import {
  buildModelInventory,
  buildPriceIndex,
  isModelInventoryAttention,
  modelInventoryCounts,
  normalizeModelKey,
  selectConfiguredModelRows,
} from './models-inventory-view';

describe('buildModelInventory', () => {
  it('lists an unconnected provider catalog as needs_key rows with shipped prices', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openai',
          models: [
            { id: 'gpt-4.1', label: 'GPT-4.1' },
            { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
          ],
        }),
      ],
      models: [
        modelPrice({
          id: 'default_price',
          modelId: 'gpt-4.1',
          catalogId: 'openai/gpt-4.1',
          source: 'default',
        }),
      ],
      providerKeys: [],
    });

    expect(rows).toEqual([
      expect.objectContaining({
        modelId: 'gpt-4.1',
        status: 'needs_key',
        priceModel: expect.objectContaining({ id: 'default_price' }),
      }),
      expect.objectContaining({
        modelId: 'gpt-4.1-mini',
        status: 'needs_key',
        priceModel: null,
      }),
    ]);
  });

  it('merges project prices into an unconnected provider catalog', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openai',
          models: [
            { id: 'gpt-4.1', label: 'GPT-4.1' },
            { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
          ],
        }),
      ],
      models: [
        modelPrice({
          id: 'custom_price',
          modelId: 'gpt-4.1',
          providerId: 'openai',
          source: 'project_custom',
        }),
      ],
      providerKeys: [],
    });

    expect(rows).toEqual([
      expect.objectContaining({
        modelId: 'gpt-4.1',
        status: 'needs_key',
        priceModel: expect.objectContaining({ id: 'custom_price' }),
      }),
      expect.objectContaining({
        modelId: 'gpt-4.1-mini',
        status: 'needs_key',
        priceModel: null,
      }),
    ]);
  });

  it('merges catalog, price, and binding data into one row per model', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openai',
          models: [
            { id: 'gpt-4.1', label: 'GPT-4.1', category: 'text' },
            { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', category: 'text' },
          ],
        }),
      ],
      models: [
        modelPrice({
          id: 'price_gpt_4_1',
          modelId: 'gpt-4.1',
          catalogId: 'openai/gpt-4.1',
          source: 'default',
        }),
      ],
      providerKeys: [providerKey({ provider: 'openai' })],
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      modelId: 'gpt-4.1',
      provider: 'openai',
      status: 'ready',
      inputPrice: 0.000002,
      outputPrice: 0.000008,
    });
    expect(rows[1]).toMatchObject({ modelId: 'gpt-4.1-mini', priceModel: null });
  });

  it('merges provider-namespaced decision catalog ids with their bindings', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'liquid',
          label: 'Liquid AI',
          models: [
            { id: 'liquid/d1.2', label: 'd1.2', category: 'decision' },
            { id: 'liquid/d1.2-ultra', label: 'd1.2 Ultra', category: 'decision' },
          ],
        }),
      ],
      models: [
        modelPrice({
          id: 'price_d1_2',
          modelId: 'd1.2',
          catalogId: 'liquid/d1.2',
          source: 'default',
        }),
      ],
      providerKeys: [
        providerKey({
          provider: 'liquid',
          bindings: [
            { gatewayModelId: 'liquid/d1.2', upstreamModelId: 'liquid/d1.2' },
            { gatewayModelId: 'liquid/d1.2-ultra', upstreamModelId: 'liquid/d1.2-ultra' },
          ],
        }),
      ],
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      modelId: 'd1.2',
      label: 'd1.2',
      category: 'decision',
      status: 'ready',
      priceModel: expect.objectContaining({ id: 'price_d1_2' }),
    });
    expect(rows[1]).toMatchObject({
      modelId: 'd1.2-ultra',
      label: 'd1.2 Ultra',
      category: 'decision',
      status: 'ready',
      priceModel: null,
    });
  });

  it('does not turn the shipped default price catalog into inventory rows', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openrouter',
          label: 'OpenRouter',
          models: [],
        }),
      ],
      models: [
        modelPrice({
          id: 'default_price',
          modelId: 'gpt-4.1',
          catalogId: 'openai/gpt-4.1',
          source: 'default',
        }),
      ],
      providerKeys: [providerKey({ provider: 'openrouter' })],
    });

    expect(rows).toEqual([]);
  });

  it('lists binding-only model ids that are absent from the catalog', () => {
    const rows = buildModelInventory({
      providers: [providerOption({ value: 'openai-compatible', models: [] })],
      models: [],
      providerKeys: [
        providerKey({
          provider: 'my-endpoint',
          providerKind: 'custom',
          driverId: 'openai-compatible',
          bindings: [{ gatewayModelId: 'inhouse-large', upstreamModelId: 'inhouse-large' }],
        }),
      ],
    });

    expect(rows).toEqual([
      expect.objectContaining({
        modelId: 'inhouse-large',
        provider: 'openai-compatible',
        status: 'ready',
        bindingState: 'bound',
      }),
    ]);
  });

  it('reports needs_key before a ready key exists', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({ value: 'openai', models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }] }),
      ],
      models: [],
      providerKeys: [
        providerKey({ provider: 'openai', enabled: false }),
        providerKey({ provider: 'openai', id: 'key_missing_secret', hasSecret: false }),
      ],
    });

    expect(rows[0]?.status).toBe('needs_key');
  });

  it('marks unmapped catalog models as not routed when keys restrict model mappings', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openai',
          models: [
            { id: 'gpt-4.1', label: 'GPT-4.1' },
            { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
          ],
        }),
      ],
      models: [],
      providerKeys: [
        providerKey({
          provider: 'openai',
          bindings: [{ gatewayModelId: 'gpt-4.1', upstreamModelId: 'gpt-4.1' }],
        }),
      ],
    });

    expect(rows.map(({ modelId, status }) => ({ modelId, status }))).toEqual([
      { modelId: 'gpt-4.1', status: 'ready' },
      { modelId: 'gpt-4.1-mini', status: 'not_routed' },
    ]);
  });

  it('treats an all-model key as routing every catalog model', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({
          value: 'openai',
          models: [
            { id: 'gpt-4.1', label: 'GPT-4.1' },
            { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
          ],
        }),
      ],
      models: [],
      providerKeys: [providerKey({ provider: 'openai' })],
    });

    expect(rows.every((row) => row.status === 'ready')).toBe(true);
  });

  it('flags a disabled binding instead of treating it as unrouted by design', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({ value: 'openai', models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }] }),
      ],
      models: [],
      providerKeys: [
        providerKey({
          provider: 'openai',
          bindings: [{ gatewayModelId: 'gpt-4.1', upstreamModelId: 'gpt-4.1', enabled: false }],
        }),
      ],
    });

    expect(rows[0]).toMatchObject({
      status: 'not_routed',
      bindingState: 'disabled',
    });
    expect(isModelInventoryAttention(rows[0]!)).toBe(true);
  });

  it('prefers a custom or override price over the default catalog price', () => {
    const rows = buildModelInventory({
      providers: [
        providerOption({ value: 'openai', models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }] }),
      ],
      models: [
        modelPrice({
          id: 'default_price',
          modelId: 'gpt-4.1',
          catalogId: 'openai/gpt-4.1',
          source: 'default',
          prices: { input: 0.000001, output: 0.000002 },
        }),
        modelPrice({
          id: 'custom_price',
          modelId: 'gpt-4.1',
          providerId: 'openai',
          source: 'project_custom',
          prices: { input: 0.000003, output: 0.000006 },
        }),
      ],
      providerKeys: [providerKey({ provider: 'openai' })],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.priceModel?.id).toBe('custom_price');
    expect(rows[0]?.inputPrice).toBe(0.000003);
  });
});

describe('model inventory attention and counts', () => {
  const rows = buildModelInventory({
    providers: [
      providerOption({
        value: 'openai',
        label: 'OpenAI',
        models: [
          { id: 'priced', label: 'Priced' },
          { id: 'unpriced', label: 'Unpriced' },
          { id: 'unmapped', label: 'Unmapped' },
        ],
      }),
    ],
    models: [
      modelPrice({
        id: 'price_priced',
        modelId: 'priced',
        catalogId: 'openai/priced',
        source: 'default',
      }),
    ],
    providerKeys: [
      providerKey({
        provider: 'openai',
        bindings: [
          { gatewayModelId: 'priced', upstreamModelId: 'priced' },
          { gatewayModelId: 'unpriced', upstreamModelId: 'unpriced' },
        ],
      }),
    ],
  });

  it('counts routable, unpriced, and attention rows', () => {
    expect(modelInventoryCounts(rows)).toEqual({
      total: 3,
      catalog: 3,
      routable: 2,
      needsKey: 0,
      notRouted: 1,
      unpriced: 1,
      attention: 1,
    });
  });

  it('does not flag a catalog model that was never mapped', () => {
    const unmapped = rows.find((row) => row.modelId === 'unmapped');
    expect(unmapped && isModelInventoryAttention(unmapped)).toBe(false);
  });
});

describe('selectConfiguredModelRows', () => {
  const provider = providerOption({
    value: 'openrouter',
    label: 'OpenRouter',
    models: [
      { id: 'added-one', label: 'Added One' },
      { id: 'added-two', label: 'Added Two' },
      { id: 'disabled-one', label: 'Disabled One' },
      { id: 'catalog-only', label: 'Catalog Only' },
    ],
  });

  it('lists explicit bindings, including disabled mappings, but not unmapped catalog rows', () => {
    const rows = buildModelInventory({
      providers: [provider],
      models: [],
      providerKeys: [
        providerKey({
          provider: 'openrouter',
          bindings: [
            { gatewayModelId: 'added-one', upstreamModelId: 'added-one' },
            { gatewayModelId: 'added-two', upstreamModelId: 'added-two' },
            {
              gatewayModelId: 'disabled-one',
              upstreamModelId: 'disabled-one',
              enabled: false,
            },
          ],
        }),
      ],
    });

    expect(selectConfiguredModelRows(rows).map((row) => row.modelId)).toEqual([
      'added-one',
      'added-two',
      'disabled-one',
    ]);
  });

  it('lists the effective catalog for an All-mode key with no bindings', () => {
    const rows = buildModelInventory({
      providers: [provider],
      models: [],
      providerKeys: [providerKey({ provider: 'openrouter', bindings: [] })],
    });

    expect(selectConfiguredModelRows(rows).map((row) => row.modelId)).toEqual([
      'added-one',
      'added-two',
      'catalog-only',
      'disabled-one',
    ]);
  });
});

function providerOption(
  input: Partial<GatewayProviderOption> & Pick<GatewayProviderOption, 'value'>,
): GatewayProviderOption {
  return {
    label: input.value,
    iconHref: `/icons/${input.value}.svg`,
    exampleModel: 'example-model',
    models: [],
    baseUrlPlaceholder: 'Default endpoint',
    ...input,
  };
}

function providerKey(input: {
  provider: string;
  id?: string;
  driverId?: string;
  providerKind?: 'preset' | 'custom';
  enabled?: boolean;
  hasSecret?: boolean;
  bindings?: ReadonlyArray<{
    gatewayModelId: string;
    upstreamModelId: string;
    enabled?: boolean;
  }>;
}): GatewayProviderKeyManagementRecord {
  const keyId = input.id ?? `key_${input.provider}`;
  return {
    id: keyId,
    organizationId: 'org_1',
    projectId: 'project_1',
    provider: input.provider,
    driverId: input.driverId ?? input.provider,
    providerKind: input.providerKind ?? 'preset',
    displayName: `${input.provider} key`,
    enabled: input.enabled ?? true,
    endpointConfig: null,
    authScheme: null,
    baseUrl: null,
    authType: 'byok',
    priority: 0,
    timeoutMs: null,
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    credentials: [
      {
        id: `credential_${keyId}`,
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId,
        label: null,
        enabled: true,
        priority: 0,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null,
        hasSecret: input.hasSecret ?? true,
        maskedSecret: input.hasSecret === false ? null : 'sk-test...WUTS',
      },
    ],
    modelBindings: (input.bindings ?? []).map((binding, index) => ({
      id: `binding_${keyId}_${index}`,
      organizationId: 'org_1',
      projectId: 'project_1',
      keyId,
      gatewayModelId: binding.gatewayModelId,
      normalizedGatewayModelId: binding.gatewayModelId.toLowerCase(),
      upstreamModelId: binding.upstreamModelId,
      normalizedUpstreamModelId: binding.upstreamModelId.toLowerCase(),
      endpointTypes: [],
      features: [],
      metadata: {},
      source: 'manual',
      enabled: binding.enabled ?? true,
      contextWindow: null,
      maxOutputTokens: null,
      pricingProfileId: null,
      lastSyncedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })),
  };
}

function modelPrice(
  input: Partial<ModelPrice> & Pick<ModelPrice, 'id' | 'modelId' | 'source'>,
): ModelPrice {
  return {
    providerId: null,
    catalogId: `openai/${input.modelId}`,
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: `${input.id}_tier`,
        name: 'Standard',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: input.prices ?? { input: 0.000002, output: 0.000008 },
      },
    ],
    ...input,
  };
}

describe('buildPriceIndex', () => {
  it('resolves a namespaced discovery id via catalogId', () => {
    const price = modelPrice({
      id: 'p1',
      modelId: 'gpt-6.2-astra',
      catalogId: 'openai/gpt-6.2-astra',
      source: 'default',
    });
    const index = buildPriceIndex([price]);

    expect(index.get('gpt-6.2-astra')?.id).toBe('p1');
    expect(index.get('openai/gpt-6.2-astra')?.id).toBe('p1');
    // Case/whitespace normalization is applied by the caller before lookup.
    expect(index.get(normalizeModelKey(' OpenAI/GPT-6.2-Astra '))?.id).toBe('p1');
  });

  it('prefers a project override over the default for the catalog alias', () => {
    const def = modelPrice({
      id: 'def',
      modelId: 'gpt-x',
      catalogId: 'openai/gpt-x',
      source: 'default',
    });
    const override = modelPrice({
      id: 'ovr',
      modelId: 'gpt-x',
      catalogId: 'openai/gpt-x',
      source: 'project_override',
    });
    const index = buildPriceIndex([def, override]);
    expect(index.get('openai/gpt-x')?.id).toBe('ovr');
  });
});
