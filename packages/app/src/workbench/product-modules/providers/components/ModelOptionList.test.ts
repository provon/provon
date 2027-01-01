import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ModelOptionList from './ModelOptionList.svelte';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import type { ModelInventoryRow } from './models-inventory-view';

const options: GatewayModelOption[] = [
  {
    value: 'openrouter/claude-opus-5.5',
    model: 'claude-opus-5.5',
    modelLabel: 'Claude Opus 5.5',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    iconHref: '/icons/openrouter.svg',
    available: true,
  },
  {
    value: 'openrouter/disabled-model',
    model: 'disabled-model',
    modelLabel: 'Disabled',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    iconHref: '',
    available: false,
  },
];

describe('ModelOptionList', () => {
  it('renders only available options with the Playground preselect href', () => {
    const html = render(ModelOptionList, {
      props: { playgroundProjectSlug: 'demo', options },
    }).body;

    expect(html).toContain('Claude Opus 5.5');
    expect(html).toContain('/projects/demo/playground?model=openrouter%2Fclaude-opus-5.5');
    expect(html).not.toContain('Disabled');
  });

  it('renders models without Playground links when no project is available', () => {
    const html = render(ModelOptionList, {
      props: { options },
    }).body;

    expect(html).toContain('Claude Opus 5.5');
    expect(html).not.toContain('/playground?model=');
    expect(html).not.toContain('Try Claude Opus 5.5 in Playground');
  });

  it('hides the redundant provider label inside a provider detail', () => {
    const shown = render(ModelOptionList, {
      props: { playgroundProjectSlug: 'demo', options },
    }).body;
    const hidden = render(ModelOptionList, {
      props: { playgroundProjectSlug: 'demo', options, showProviderLabel: false },
    }).body;

    expect(shown).toContain('OpenRouter');
    expect(hidden).not.toContain('>OpenRouter<');
  });

  it('places the price beside the model id and keeps the row link stretched', () => {
    const inventoryRows = [
      {
        provider: 'openrouter',
        modelId: 'claude-opus-5.5',
        priceModel: { id: 'price-1' },
        inputPrice: 0.000001,
        outputPrice: 0.000002,
      },
    ] as unknown as ModelInventoryRow[];

    const html = render(ModelOptionList, {
      props: { playgroundProjectSlug: 'demo', options, inventoryRows },
    }).body;

    // Price is rendered after the model id in the same subtitle line.
    const idIndex = html.indexOf('openrouter/claude-opus-5.5');
    const priceIndex = html.indexOf('$1.00 / $2.00');
    expect(idIndex).toBeGreaterThanOrEqual(0);
    expect(priceIndex).toBeGreaterThan(idIndex);
    // The whole row is one stretched link.
    expect(html).toContain('absolute');
    expect(html).toContain('inset-0');
    expect(html).toContain('z-0');
  });
});
