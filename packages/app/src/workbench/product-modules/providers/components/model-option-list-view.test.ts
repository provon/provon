import { describe, expect, it } from 'vitest';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { filterModelOptions, sortModelOptions } from './model-option-list-view';
import type { ModelInventoryRow } from './models-inventory-view';

const options: GatewayModelOption[] = [
  {
    value: 'openai/gpt-6.2-astra-fast',
    model: 'gpt-6.2-astra-fast',
    modelLabel: 'GPT-6.2 Astra (Fast)',
    provider: 'openai',
    providerLabel: 'OpenAI',
    iconHref: '/openai.svg',
    available: true,
  },
  {
    value: 'openrouter/deepseek/deepseek-v4-flash',
    model: 'deepseek/deepseek-v4-flash',
    modelLabel: 'DeepSeek V4 Flash',
    provider: 'openrouter',
    providerLabel: 'OpenRouter',
    iconHref: '/openrouter.svg',
    available: true,
  },
  {
    value: 'liquid/d1.2',
    model: 'd1.2',
    modelLabel: 'd1.2',
    provider: 'liquid',
    providerLabel: 'Liquid AI',
    iconHref: '/liquid.svg',
    available: true,
  },
];

describe('filterModelOptions', () => {
  it('returns every option for a blank query', () => {
    expect(filterModelOptions(options, '   ')).toHaveLength(3);
  });

  it('matches display labels case-insensitively', () => {
    expect(filterModelOptions(options, 'astra')).toEqual([options[0]]);
    expect(filterModelOptions(options, 'DEEPSEEK')).toEqual([options[1]]);
  });

  it('matches gateway values and raw model ids', () => {
    expect(filterModelOptions(options, 'gpt-6.2')).toEqual([options[0]]);
    expect(filterModelOptions(options, 'deepseek-v4-flash')).toEqual([options[1]]);
  });

  it('matches provider labels and ids', () => {
    expect(filterModelOptions(options, 'liquid')).toEqual([options[2]]);
    expect(filterModelOptions(options, 'openrouter')).toEqual([options[1]]);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterModelOptions(options, 'claude')).toEqual([]);
  });
});

describe('sortModelOptions', () => {
  it('keeps original order for the default mode', () => {
    expect(sortModelOptions(options, 'default').map((option) => option.value)).toEqual(
      options.map((option) => option.value),
    );
  });

  it('sorts by display name ascending and descending', () => {
    expect(sortModelOptions(options, 'name-asc').map((option) => option.modelLabel)).toEqual([
      'd1.2',
      'DeepSeek V4 Flash',
      'GPT-6.2 Astra (Fast)',
    ]);
    expect(sortModelOptions(options, 'name-desc').map((option) => option.modelLabel)).toEqual([
      'GPT-6.2 Astra (Fast)',
      'DeepSeek V4 Flash',
      'd1.2',
    ]);
  });

  it('sorts by provider name', () => {
    expect(sortModelOptions(options, 'provider-asc').map((option) => option.providerLabel)).toEqual(
      ['Liquid AI', 'OpenAI', 'OpenRouter'],
    );
  });

  it('sorts by resolved input price and puts unpriced models last', () => {
    const inventoryRows = [
      { provider: 'openai', modelId: 'gpt-6.2-astra-fast', inputPrice: 0.016, outputPrice: 0.08 },
      {
        provider: 'openrouter',
        modelId: 'deepseek/deepseek-v4-flash',
        inputPrice: 0.0002,
        outputPrice: 0.0008,
      },
      { provider: 'liquid', modelId: 'd1.2', inputPrice: null, outputPrice: null },
    ] as unknown as ModelInventoryRow[];

    const asc = sortModelOptions(options, 'price-asc', inventoryRows).map((option) => option.value);
    expect(asc).toEqual([
      'openrouter/deepseek/deepseek-v4-flash',
      'openai/gpt-6.2-astra-fast',
      'liquid/d1.2',
    ]);

    const desc = sortModelOptions(options, 'price-desc', inventoryRows).map(
      (option) => option.value,
    );
    expect(desc).toEqual([
      'openai/gpt-6.2-astra-fast',
      'openrouter/deepseek/deepseek-v4-flash',
      'liquid/d1.2',
    ]);
  });

  it('uses name as a stable tie-breaker for equal prices', () => {
    const priced: GatewayModelOption[] = [
      { ...options[0]!, modelLabel: 'Zeta' },
      { ...options[1]!, modelLabel: 'Alpha' },
    ];
    const inventoryRows = [
      { provider: 'openai', modelId: 'gpt-6.2-astra-fast', inputPrice: 0.01, outputPrice: 0.02 },
      {
        provider: 'openrouter',
        modelId: 'deepseek/deepseek-v4-flash',
        inputPrice: 0.01,
        outputPrice: 0.02,
      },
    ] as unknown as ModelInventoryRow[];

    expect(
      sortModelOptions(priced, 'price-asc', inventoryRows).map((option) => option.modelLabel),
    ).toEqual(['Alpha', 'Zeta']);
  });
});
