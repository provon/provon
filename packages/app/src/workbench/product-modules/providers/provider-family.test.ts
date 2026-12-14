import { describe, expect, it } from 'vitest';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import {
  familyEndpointTypes,
  familySwitchLabels,
  providerBelongsToFamily,
  providerFamilies,
  providerIsDecisionOnly,
  providerKeyBelongsToFamily,
} from './provider-family';

function providerOption(input: Partial<GatewayProviderOption>): GatewayProviderOption {
  return {
    value: 'provider',
    label: 'Provider',
    iconHref: '/icons/provider.svg',
    exampleModel: 'example-model',
    models: [],
    baseUrlPlaceholder: 'Default endpoint',
    ...input,
  };
}

describe('providerFamilies', () => {
  it('classifies decision-only presets by their endpoint families', () => {
    const liquid = providerOption({ value: 'liquid', endpoints: ['decisions'] });

    expect(providerFamilies(liquid)).toEqual(['decision']);
    expect(providerIsDecisionOnly(liquid)).toBe(true);
    expect(providerBelongsToFamily(liquid, 'chat')).toBe(false);
  });

  it('classifies generative providers as chat even when they list no decisions endpoint', () => {
    const openai = providerOption({
      value: 'openai',
      endpoints: ['chat-completions', 'responses', 'embeddings'],
    });

    expect(providerFamilies(openai)).toEqual(['chat']);
    expect(providerIsDecisionOnly(openai)).toBe(false);
  });

  it('keeps a provider that serves both endpoint families in both inventories', () => {
    const mixed = providerOption({
      value: 'mixed',
      endpoints: ['chat-completions', 'decisions'],
    });

    expect(providerFamilies(mixed)).toEqual(['chat', 'decision']);
    expect(providerIsDecisionOnly(mixed)).toBe(false);
  });

  it('falls back to the driver when the catalog carries no endpoint metadata', () => {
    expect(
      providerFamilies(providerOption({ value: 'my-decisions', driverId: 'systemone' })),
    ).toEqual(['decision']);
    expect(
      providerFamilies(providerOption({ value: 'internal', driverId: 'openai-compatible' })),
    ).toEqual(['chat']);
  });
});

describe('familyEndpointTypes', () => {
  it('returns the full chat protocol set for chat quick-add writes', () => {
    expect(familyEndpointTypes('chat')).toEqual(['chat-completions', 'responses', 'messages']);
  });

  it('narrows chat protocols to the provider driver capabilities', () => {
    expect(familyEndpointTypes('chat', ['chat-completions', 'responses', 'embeddings'])).toEqual([
      'chat-completions',
      'responses',
    ]);
    expect(familyEndpointTypes('chat', ['chat-completions', 'responses', 'messages'])).toEqual([
      'chat-completions',
      'responses',
      'messages',
    ]);
  });

  it('uses the decisions endpoint for decision quick-add writes', () => {
    expect(familyEndpointTypes('decision')).toEqual(['decisions']);
  });
});

describe('familySwitchLabels', () => {
  it('appends available model counts to each family label', () => {
    expect(familySwitchLabels(6, 4)).toEqual({ chat: 'Chat 6', decision: 'Decision 4' });
  });

  it('keeps bare labels when counts are unavailable', () => {
    expect(familySwitchLabels(null, undefined)).toEqual({ chat: 'Chat', decision: 'Decision' });
  });
});

describe('providerKeyBelongsToFamily', () => {
  it('uses the catalog option when the key provider is still listed', () => {
    const key = { provider: 'liquid', driverId: 'liquid', providerKind: 'preset' as const };
    const liquid = providerOption({ value: 'liquid', endpoints: ['decisions'] });

    expect(providerKeyBelongsToFamily(key, liquid, 'decision')).toBe(true);
    expect(providerKeyBelongsToFamily(key, liquid, 'chat')).toBe(false);
  });

  it('keeps orphaned SystemOne keys out of the chat inventory', () => {
    const key = {
      provider: 'my-decisions',
      driverId: 'systemone',
      providerKind: 'custom' as const,
    };

    expect(providerKeyBelongsToFamily(key, undefined, 'decision')).toBe(true);
    expect(providerKeyBelongsToFamily(key, undefined, 'chat')).toBe(false);
  });
});
