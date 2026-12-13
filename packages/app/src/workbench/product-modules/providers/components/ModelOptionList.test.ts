import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ModelOptionList from './ModelOptionList.svelte';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';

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
      props: { projectSlug: 'demo', options },
    }).body;

    expect(html).toContain('Claude Opus 5.5');
    expect(html).toContain('/projects/demo/playground?model=openrouter%2Fclaude-opus-5.5');
    expect(html).not.toContain('Disabled');
  });

  it('hides the redundant provider label inside a provider detail', () => {
    const shown = render(ModelOptionList, {
      props: { projectSlug: 'demo', options },
    }).body;
    const hidden = render(ModelOptionList, {
      props: { projectSlug: 'demo', options, showProviderLabel: false },
    }).body;

    expect(shown).toContain('OpenRouter');
    expect(hidden).not.toContain('>OpenRouter<');
  });
});
