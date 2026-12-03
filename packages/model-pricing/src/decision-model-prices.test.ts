import { describe, expect, it } from 'vitest';
import { calculateModelCost, findModelPrice } from './service.js';

describe('decision model prices', () => {
  it.each([
    ['liquid/d1.2', 'liquid', 'd1.2', 2e-8],
    ['liquid/d1.2-ultra', 'liquid', 'd1.2-ultra', 4.2e-8],
    ['fastino/glide', 'fastino', 'glide', 4e-8],
    ['typesafe/jev-latest', 'typesafe', 'jev-latest', 4.2e-8],
    ['subq/subq-snap-1.2', 'subq', 'subq-snap-1.2', 4e-8],
    ['subq/subq-snap-latest', 'subq', 'subq-snap-latest', 4e-8],
  ])('prices %s as input-only', (model, providerId, modelId, inputPrice) => {
    const match = findModelPrice(model, { providerId });

    expect(match?.model.modelId).toBe(modelId);
    expect(match?.pricingTier.prices).toEqual({ input: inputPrice, output: 0 });
  });

  it('prices the versioned Jev response model so traces stay attributable', () => {
    const cost = calculateModelCost({
      providerId: 'typesafe',
      requestModel: 'typesafe/jev-latest',
      responseModel: 'jev-1.14.0',
      usage: {
        input_tokens: 1_000,
        output_tokens: 40,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    });

    expect(cost.input_cost_usd).toBeCloseTo(0.000042, 12);
    expect(cost.output_cost_usd).toBe(0);
    expect(cost.total_cost_usd).toBeCloseTo(0.000042, 12);
    expect(cost.matched_model_name).toBe('jev-1.14.0');
  });
});
