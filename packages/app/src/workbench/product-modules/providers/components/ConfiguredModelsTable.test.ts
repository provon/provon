import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ConfiguredModelsTable from './ConfiguredModelsTable.svelte';
import type { GatewayModelOption, GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { ModelPrice } from '@provon/model-pricing/types';
import { buildModelInventory } from './models-inventory-view';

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
      props: { projectSlug: 'demo', family: 'chat', options: models },
    }).body;

    expect(html).toContain('/projects/demo/playground?model=deepseek%2Fdeepseek-flash');
    expect(html).toContain('DeepSeek Flash');
    expect(html).toContain('aria-label="Try DeepSeek Flash in Playground"');
    // Unavailable models are not offered as trials.
    expect(html).not.toContain('Old Model');
  });

  it('links decision models to the decision Playground', () => {
    const html = render(ConfiguredModelsTable, {
      props: { projectSlug: 'demo', family: 'decision', options: models },
    }).body;

    expect(html).toContain('/projects/demo/playground/decisions?model=liquid%2Fd1.2');
  });

  it('shows the connect-provider empty state when nothing is ready', () => {
    const html = render(ConfiguredModelsTable, {
      props: { projectSlug: 'demo', family: 'chat', options: [models[2]!] },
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
      props: { projectSlug: 'demo', family: 'chat', options: models, inventoryRows },
    }).body;

    expect(html).toContain('$1.00 / $2.00');
  });
});
