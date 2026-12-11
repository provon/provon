import { describe, expect, it } from 'vitest';
import { buildModelsDevVercel } from './models-dev.js';
import { findModelPrice } from '../../packages/model-pricing/src/service.js';

function payload(...models: Record<string, unknown>[]) {
  return {
    vercel: { models: Object.fromEntries(models.map((model) => [model.id, model])) },
    openai: { models: { ignored: { id: 'ignored', name: 'Ignored', cost: { input: 100 } } } },
  };
}

describe('buildModelsDevVercel', () => {
  it('uses only the Vercel dataset and converts token prices without redundant aliases', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'vendor/model',
        name: 'Model',
        reasoning: true,
        tool_call: true,
        cost: { input: 2.5, output: 10, cache_read: 0.25, cache_write: 3.125 },
      }),
    );
    expect(result.catalog).toEqual([
      {
        id: 'vendor/model',
        label: 'Model',
        category: 'text',
        tags: ['prompt-caching', 'reasoning', 'tools'],
      },
    ]);
    expect(result.prices[0]).toMatchObject({
      id: 'catalog_vendor_model',
      modelId: 'model',
      catalogId: 'vendor/model',
      providerId: null,
    });
    expect(result.prices[0]!.pricingTiers[0]!.prices).toEqual({
      input: 0.0000025,
      output: 0.00001,
      input_cache_read: 0.00000025,
      input_cache_creation: 0.000003125,
    });
  });

  it('adds the provider-native id beside a marketing catalog id', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'deepseek/deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        cost: { input: 0.3, output: 1.2, cache_read: 0.006 },
      }),
    );
    expect(result.catalog.map((entry) => entry.id)).toEqual([
      'deepseek/deepseek-v4.1-flash',
      'deepseek/deepseek-flash',
    ]);
    expect(
      result.prices.find((price) => price.catalogId === 'deepseek/deepseek-flash'),
    ).toMatchObject({
      modelId: 'deepseek-flash',
      pricingTiers: [
        expect.objectContaining({
          prices: { input: 3e-7, output: 1.2e-6, input_cache_read: 6e-9 },
        }),
      ],
    });
  });

  it('converts decimal and scientific notation costs without division drift', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'vendor/model',
        name: 'Model',
        cost: { input: 0.95, output: 1e-7 },
      }),
    );
    expect(result.prices[0]!.pricingTiers[0]!.prices).toEqual({ input: 9.5e-7, output: 1e-13 });
  });

  it('keeps unpriced models in discovery without inventing price definitions or zero buckets', () => {
    const result = buildModelsDevVercel(
      payload(
        { id: 'vendor/image', name: 'Image', type: 'image' },
        { id: 'vendor/free', name: 'Free', cost: { input: 0 } },
        { id: 'vendor/embedding', name: 'Embedding', type: 'embedding' },
      ),
    );
    expect(result.catalog).toHaveLength(3);
    expect(result.prices).toHaveLength(1);
    expect(result.prices[0]!.pricingTiers[0]!.prices).toEqual({ input: 0 });
  });

  it('uses published token rates for multimodal models without guessing per-image or audio rates', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'vendor/image',
        name: 'Image',
        type: 'image',
        cost: { input: 5, output: 30, input_audio: 20 },
      }),
    );
    expect(result.catalog[0]!.category).toBe('image');
    expect(result.prices[0]!.pricingTiers[0]!.prices).toEqual({ input: 0.000005, output: 0.00003 });
  });

  it('does not retain models, tags or prices from previous builds', () => {
    const original = payload({
      id: 'vendor/old',
      name: 'Old',
      tool_call: true,
      cost: { input: 2 },
    });
    buildModelsDevVercel(original);
    const current = buildModelsDevVercel(payload({ id: 'vendor/new', name: 'New' }));
    expect(current.catalog).toEqual([{ id: 'vendor/new', label: 'New', category: 'text' }]);
    expect(current.prices).toEqual([]);
  });

  it('derives price IDs from the current namespace rather than historical aliases', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'renamed/model',
        name: 'Model',
        cost: { input: 2 },
      }),
    );
    expect(result.prices[0]).toMatchObject({
      id: 'catalog_renamed_model',
      catalogId: 'renamed/model',
      modelId: 'model',
    });
  });

  it('selects the highest matching context bracket and inherits only current default buckets', () => {
    const result = buildModelsDevVercel(
      payload({
        id: 'vendor/model',
        name: 'Model',
        cost: {
          input: 1,
          output: 4,
          tiers: [
            { input: 2, tier: { type: 'context', size: 200001 } },
            { input: 4, tier: { type: 'context', size: 400001 } },
          ],
        },
      }),
    );
    const match = (inputTokens: number) =>
      findModelPrice('model', {
        models: result.prices,
        usageDetails: { input_tokens: inputTokens },
      })!.pricingTier;
    expect(match(200000).isDefault).toBe(true);
    expect(match(200001).prices.input).toBe(0.000002);
    expect(match(400001).prices).toEqual({ input: 0.000004, output: 0.000004 });
  });

  it('is deterministic regardless of upstream object order', () => {
    const a = { id: 'vendor/a', name: 'A', cost: { input: 1 } };
    const b = { id: 'vendor/b', name: 'B', cost: { input: 2 } };
    expect(buildModelsDevVercel(payload(a, b))).toEqual(buildModelsDevVercel(payload(b, a)));
  });

  it('rejects empty datasets, invalid IDs, duplicate price identities and invalid rates', () => {
    expect(() => buildModelsDevVercel({})).toThrow();
    expect(() => buildModelsDevVercel({ vercel: { models: {} } })).toThrow();
    expect(() => buildModelsDevVercel(payload({ id: '../escape', name: 'Invalid' }))).toThrow();
    expect(() =>
      buildModelsDevVercel(
        payload(
          { id: 'vendor/a-b', name: 'A', cost: { input: 1 } },
          { id: 'vendor/a.b', name: 'B', cost: { input: 2 } },
        ),
      ),
    ).toThrow();
    expect(() =>
      buildModelsDevVercel(
        payload(
          { id: 'vendor/model', name: 'A', cost: { input: 1 } },
          { id: 'other/model', name: 'B', cost: { input: 2 } },
        ),
      ),
    ).toThrow();
    for (const input of [-1, null, NaN, '2']) {
      expect(() =>
        buildModelsDevVercel(
          payload({
            id: 'vendor/model',
            name: 'Model',
            cost: { input },
          }),
        ),
      ).toThrow();
    }
  });

  it('rejects unsupported and duplicate context tiers', () => {
    for (const tiers of [
      [{ input: 2, tier: { type: 'unknown', size: 100 } }],
      [{ input: 2, tier: { type: 'context', size: 0 } }],
      [
        { input: 2, tier: { type: 'context', size: 100 } },
        { input: 3, tier: { type: 'context', size: 100 } },
      ],
    ]) {
      expect(() =>
        buildModelsDevVercel(
          payload({
            id: 'vendor/model',
            name: 'Model',
            cost: { input: 1, tiers },
          }),
        ),
      ).toThrow();
    }
  });
});
