import { describe, expect, it } from 'vitest';
import { buildPriceFeed } from './price-feed.js';
import type { ModelPrice, PricingTier } from './types.js';

function tier(overrides: Partial<PricingTier> = {}): PricingTier {
  return {
    id: 'tier-default',
    name: 'Provon',
    isDefault: true,
    priority: 0,
    conditions: [],
    prices: {},
    ...overrides,
  };
}

function model(overrides: Partial<ModelPrice> = {}): ModelPrice {
  return {
    id: 'catalog_provider_model_a',
    modelId: 'model-a',
    providerId: null,
    catalogId: 'provider/model-a',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [tier()],
    ...overrides,
  };
}

describe('buildPriceFeed', () => {
  it('converts per-token USD to per-1M USD', () => {
    const feed = buildPriceFeed({
      models: [
        model({
          pricingTiers: [tier({ prices: { input: 0.00000135, output: 0.0000054 } })],
        }),
      ],
      catalog: [{ id: 'provider/model-a', label: 'Model A', category: 'text', tags: [] }],
    });
    expect(feed.models[0].defaultRates.input).toBeCloseTo(1.35, 6);
    expect(feed.models[0].defaultRates.output).toBeCloseTo(5.4, 6);
  });

  it('leaves unpriced buckets null rather than 0', () => {
    const feed = buildPriceFeed({
      models: [model({ pricingTiers: [tier({ prices: { input: 0.000001 } })] })],
    });
    const r = feed.models[0].defaultRates;
    expect(r.input).not.toBeNull();
    expect(r.output).toBeNull();
    expect(r.output_reasoning).toBeNull();
    expect(r.input_cache_read).toBeNull();
    expect(r.input_cache_creation).toBeNull();
  });

  it('folds accepted aliases into canonical buckets', () => {
    const feed = buildPriceFeed({
      models: [
        model({
          pricingTiers: [
            tier({
              prices: {
                prompt_token_count: 0.000002,
                candidates_token_count: 0.000008,
                reasoning_output_tokens: 0.0001,
                cache_read_input_tokens: 0.0000001,
                cache_creation_input_tokens: 0.000003,
              },
            }),
          ],
        }),
      ],
    });
    const r = feed.models[0].defaultRates;
    expect(r.input).toBeCloseTo(2, 6);
    expect(r.output).toBeCloseTo(8, 6);
    expect(r.output_reasoning).toBeCloseTo(100, 6);
    expect(r.input_cache_read).toBeCloseTo(0.1, 6);
    expect(r.input_cache_creation).toBeCloseTo(3, 6);
  });

  it('preserves conditional tiers with conditions intact', () => {
    const feed = buildPriceFeed({
      models: [
        model({
          pricingTiers: [
            tier({ prices: { input: 0.000001, output: 0.000004 } }),
            tier({
              id: 'tier-long-ctx',
              name: 'Long context',
              isDefault: false,
              priority: 100,
              conditions: [{ usageDetailPattern: 'input_tokens', operator: 'gte', value: 200000 }],
              prices: { input: 0.000002, output: 0.000008 },
            }),
          ],
        }),
      ],
    });
    const m = feed.models[0];
    expect(m.conditionalTiers).toHaveLength(1);
    const ct = m.conditionalTiers[0];
    expect(ct.id).toBe('tier-long-ctx');
    expect(ct.conditions).toEqual([
      { usageDetailPattern: 'input_tokens', operator: 'gte', value: 200000 },
    ]);
    expect(ct.rates.input).toBeCloseTo(2, 6);
  });

  it('emits label from catalog when catalogId matches', () => {
    const feed = buildPriceFeed({
      models: [model({ catalogId: 'provider/model-a' })],
      catalog: [{ id: 'provider/model-a', label: 'Model A', category: 'text', tags: [] }],
    });
    expect(feed.models[0].label).toBe('Model A');
  });

  it('label is null when catalogId not in catalog', () => {
    const feed = buildPriceFeed({ models: [model({ catalogId: 'provider/missing' })] });
    expect(feed.models[0].label).toBeNull();
  });

  it('version hash is stable for identical input and differs on price change', () => {
    const models = [model({ pricingTiers: [tier({ prices: { input: 0.000001 } })] })];
    const v1 = buildPriceFeed({ models }).version;
    const v2 = buildPriceFeed({ models }).version;
    expect(v1).toBe(v2);
    const v3 = buildPriceFeed({
      models: [model({ pricingTiers: [tier({ prices: { input: 0.000002 } })] })],
    }).version;
    expect(v3).not.toBe(v1);
  });

  it('source is always provon-catalog', () => {
    const feed = buildPriceFeed({ models: [model()] });
    expect(feed.source).toBe('provon-catalog');
  });

  it('real catalog builds without throwing and emits >= 100 models', () => {
    const feed = buildPriceFeed();
    expect(feed.models.length).toBeGreaterThan(100);
    expect(feed.source).toBe('provon-catalog');
    expect(feed.version).toMatch(/^[0-9a-f]{16}$/);
  });
});
