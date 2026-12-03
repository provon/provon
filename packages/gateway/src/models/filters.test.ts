import { listDefaultModelPrices } from '@provon/model-pricing/service';
import { describe, expect, it } from 'vitest';
import { filterGatewayModelPricesForProvider } from './filters.js';

describe('gateway model price filters', () => {
  it('uses catalog model ids for provider filtering while exposing plain model ids', () => {
    const models = filterGatewayModelPricesForProvider('kimi', listDefaultModelPrices());

    expect(models).toContainEqual(
      expect.objectContaining({
        modelId: 'kimi-k2.7-code',
        catalogId: 'moonshotai/kimi-k2.7-code',
      }),
    );
    expect(models.every((model) => model.catalogId?.startsWith('moonshotai/'))).toBe(true);
  });

  it('resolves hand-maintained decision model prices by provider namespace', () => {
    const defaults = listDefaultModelPrices();
    for (const [provider, modelId] of [
      ['liquid', 'd1.2'],
      ['fastino', 'glide'],
      ['typesafe', 'jev-latest'],
      ['subq', 'subq-snap-latest'],
    ] as const) {
      const models = filterGatewayModelPricesForProvider(provider, defaults);
      expect(models).toContainEqual(
        expect.objectContaining({ modelId, catalogId: `${provider}/${modelId}` }),
      );
    }
  });
});
