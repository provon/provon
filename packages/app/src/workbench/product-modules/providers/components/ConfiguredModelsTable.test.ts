import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import ConfiguredModelsTable from './ConfiguredModelsTable.svelte';
import type { GatewayModelOption, GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { ModelPrice } from '@provon/model-pricing/types';
import { buildModelInventory } from './models-inventory-view';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$lib/api/browser-client', () => ({
  apiClient: { withOrganization: () => ({}) },
}));

const models: GatewayModelOption[] = [
  {
    value: 'deepseek/deepseek-flash',
    model: 'deepseek-flash',
    modelLabel: 'DeepSeek Flash',
    provider: 'deepseek',
    providerLabel: 'DeepSeek',
    iconHref: '/icons/deepseek.svg',
    available: true,
  },
  {
    value: 'liquid/d1.2',
    model: 'd1.2',
    modelLabel: 'Liquid D1.2',
    provider: 'liquid',
    providerLabel: 'Liquid',
    iconHref: '/icons/liquid.svg',
    available: true,
  },
  {
    value: 'old/model',
    model: 'old',
    modelLabel: 'Old Model',
    provider: 'old',
    providerLabel: 'Old',
    iconHref: '',
    available: false,
    disabledReason: 'No ready key',
  },
];

describe('ConfiguredModelsTable', () => {
  it('links each ready model to the chat Playground with the model preselected', () => {
    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'chat',
        options: models,
      },
    }).body;

    expect(html).toContain('/projects/demo/playground?model=deepseek%2Fdeepseek-flash');
    expect(html).toContain('DeepSeek Flash');
    expect(html).toContain('aria-label="Try DeepSeek Flash in Playground"');
    // Unavailable models are not offered as trials.
    expect(html).not.toContain('Old Model');
  });

  it('links decision models to the decision Playground', () => {
    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'decision',
        options: models,
      },
    }).body;

    expect(html).toContain('/projects/demo/playground/decisions?model=liquid%2Fd1.2');
  });

  it('hides Playground links when no Playground project is available', () => {
    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        family: 'chat',
        options: models,
      },
    }).body;

    expect(html).toContain('DeepSeek Flash');
    expect(html).not.toContain('/playground?model=');
    expect(html).not.toContain('Try DeepSeek Flash in Playground');
  });

  it('shows the connect-provider empty state when nothing is ready', () => {
    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'chat',
        options: [models[2]!],
      },
    }).body;

    expect(html).toContain('No available models yet');
  });

  it('shows the resolved input/output price for a matching inventory row', () => {
    const provider = {
      value: 'deepseek',
      label: 'DeepSeek',
      iconHref: '/icons/deepseek.svg',
      models: [{ id: 'deepseek-flash', label: 'DeepSeek Flash' }],
    } as GatewayProviderOption;
    const price = {
      id: 'price_flash',
      modelId: 'deepseek-flash',
      providerId: 'deepseek',
      source: 'default',
      pricingTiers: [
        {
          id: 'tier',
          name: 'Standard',
          isDefault: true,
          priority: 0,
          conditions: [],
          prices: { input: 0.000001, output: 0.000002 },
        },
      ],
    } as ModelPrice;
    const inventoryRows = buildModelInventory({
      providers: [provider],
      models: [price],
      providerKeys: [],
    });

    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'chat',
        options: models,
        inventoryRows,
      },
    }).body;

    expect(html).toContain('$1.00 / $2.00');
  });

  it('renders a compact sticky filter/sort band and lets the page own scrolling', () => {
    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'decision',
        options: models,
      },
    }).body;

    expect(html).toContain('aria-label="Filter available models"');
    expect(html).toContain('aria-label="Sort models"');
    expect(html).toContain('Default order');
    // The controls match the Settings search field's compact h-8 height.
    expect(html).toContain('data-size="sm"');
    // The band sticks within the owning scroll container; the list no longer
    // carries its own capped scroll region (which nested-scroll conflicted).
    expect(html).toContain('sticky top-0');
    expect(html).not.toContain('max-h-[min(32rem,70vh)]');
    expect(html).not.toContain('overscroll-contain overflow-y-auto');
  });

  it('shows edit/remove actions only for rows backed by an explicit binding', () => {
    const providerKeys = [
      {
        id: 'key-1',
        provider: 'deepseek',
        driverId: 'deepseek',
        providerKind: 'preset',
        displayName: 'DeepSeek key',
        enabled: true,
        credentials: [],
        modelBindings: [
          {
            id: 'binding-1',
            keyId: 'key-1',
            gatewayModelId: 'deepseek-flash',
            upstreamModelId: 'deepseek-flash',
            endpointTypes: ['chat-completions'],
            features: [],
            enabled: true,
          },
        ],
      },
    ] as unknown as Parameters<typeof ConfiguredModelsTable>[0]['props']['providerKeys'];

    const html = render(ConfiguredModelsTable, {
      props: {
        organizationId: 'org_1',
        organizationSlug: 'acme',
        playgroundProjectSlug: 'demo',
        family: 'chat',
        options: models,
        providerKeys,
      },
    }).body;

    expect(html).toContain('aria-label="Edit DeepSeek Flash"');
    expect(html).toContain('aria-label="Remove DeepSeek Flash"');
    // Management actions reveal on hover/focus without a divider.
    expect(html).not.toContain('mx-1 h-4 w-px shrink-0 bg-border');
    expect(html).toContain('md:group-focus-within:opacity-100');
    // The redundant visible "Try" label is gone; the link keeps its accessible label.
    expect(html).toContain('aria-label="Try DeepSeek Flash in Playground"');
    expect(html).not.toMatch(/>\s*Try\s*</);
    // The unavailable fixture model and the provider-less fallback have no actions.
    expect(html).not.toContain('Edit Disabled');
  });
});
