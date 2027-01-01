import { describe, expect, it } from 'vitest';
import {
  calculateModelCost,
  findModelPrice,
  listDefaultModelPrices,
  resolveOrganizationModelPrices,
} from './service.js';
import type { ModelPrice, OrganizationModelPriceRecord } from './types.js';

describe('model pricing', () => {
  it('matches default model prices case-insensitively with provider prefixes', () => {
    const match = findModelPrice('GPT-4O', { providerId: 'openai' });

    expect(match?.model.providerId).toBeNull();
    expect(match?.model.modelId).toBe('gpt-4o');
    expect(match?.model.catalogId).toBe('openai/gpt-4o');
    expect(match?.pricingTier.isDefault).toBe(true);
  });

  it('matches default prices by model id regardless of the provider prefix', () => {
    const match = findModelPrice('custom/kimi-k2.7-code');

    expect(match?.model.modelId).toBe('kimi-k2.7-code');
    expect(match?.model.catalogId).toBe('moonshotai/kimi-k2.7-code');
    expect(match?.pricingTier.prices.input).toBe(9.5e-7);
    expect(match?.pricingTier.prices.output).toBe(0.000004);
  });

  it('prefers a project price scoped to the observed provider', () => {
    const strictCustomPrice: ModelPrice = {
      id: 'custom_kimi_price',
      modelId: 'kimi-k2.7-code',
      providerId: 'custom',
      catalogId: null,
      source: 'org_custom',
      baseModelPriceId: null,
      pricingTiers: [
        {
          id: 'custom_kimi_price_default',
          name: 'Custom',
          isDefault: true,
          priority: 0,
          conditions: [],
          prices: {
            input: 0.00001,
            output: 0.00002,
          },
        },
      ],
    };
    const models = [...listDefaultModelPrices(), strictCustomPrice];

    expect(findModelPrice('custom/kimi-k2.7-code', { models })?.model.id).toBe('custom_kimi_price');
    expect(findModelPrice('other/kimi-k2.7-code', { models })?.model.modelId).toBe(
      'kimi-k2.7-code',
    );
  });

  it('preserves catalog identity when a project overrides a default price', () => {
    const base = listDefaultModelPrices().find((model) => model.modelId === 'kimi-k2.7-code')!;
    const { catalogId: _catalogId, ...storedBase } = base;
    const override: OrganizationModelPriceRecord = {
      ...storedBase,
      id: 'override_kimi_price',
      organizationId: 'org_1',
      projectId: 'project_1',
      source: 'org_override',
      baseModelPriceId: base.id,
      createdAt: 1,
      updatedAt: 1,
    };

    const models = resolveOrganizationModelPrices([override], { defaults: [base] });
    const resolved = models.find((model) => model.id === override.id);

    expect(resolved?.modelId).toBe('kimi-k2.7-code');
    expect(resolved?.catalogId).toBe('moonshotai/kimi-k2.7-code');
  });

  it('calculates token costs from matched model prices', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'gpt-4o',
      usage: {
        input_tokens: 1_000,
        output_tokens: 500,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    });

    expect(cost.pricing_source).toBe('default');
    expect(cost.input_cost_usd).toBe(0.0025);
    expect(cost.output_cost_usd).toBe(0.005);
    expect(cost.total_cost_usd).toBe(0.0075);
    expect(cost.matched_model_name).toBe('gpt-4o');
  });

  it('adds distinct usage buckets even when their costs are equal', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'gpt-4o',
      usage: {
        input_tokens: 1_000,
        output_tokens: 250,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    });

    expect(cost.input_cost_usd).toBe(0.0025);
    expect(cost.output_cost_usd).toBe(0.0025);
    expect(cost.total_cost_usd).toBe(0.005);
  });

  it('uses catalog model prices for current OpenAI model ids', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'gpt-5.5',
      usage: {
        input_tokens: 1_000,
        output_tokens: 500,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    });

    expect(cost.input_cost_usd).toBe(0.005);
    expect(cost.output_cost_usd).toBe(0.015);
    expect(cost.total_cost_usd).toBe(0.02);
    expect(findModelPrice('openai/gpt-5.5-pro')?.pricingTier.prices.input).toBe(0.00003);
    expect(findModelPrice('openai/gpt-5.5-pro')?.pricingTier.prices.output).toBe(0.00018);
  });

  it('matches current catalog OpenAI specialized price definitions', () => {
    expect(
      findModelPrice('gpt-5.3-codex', { providerId: 'openai' })?.pricingTier.prices.output,
    ).toBe(0.000014);
    // models.dev lists Whisper for discovery but does not publish a token price.
    expect(findModelPrice('whisper-1')).toBeNull();
  });

  it('charges token details without double charging OTel aggregate usage', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'gpt-4o',
      usage: {
        input_tokens: 1_000,
        output_tokens: 500,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: 300,
      },
    });

    expect(cost.input_cost_usd).toBe(0.00175);
    expect(cost.output_cost_usd).toBe(0.005);
    expect(cost.cache_read_input_cost_usd).toBe(0.000375);
    expect(cost.total_cost_usd).toBe(0.007125);
  });

  it('does not double charge reasoning tokens included in OTel output usage', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'o3-mini',
      usage: {
        input_tokens: 1_000,
        output_tokens: 500,
        reasoning_output_tokens: 100,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    });

    expect(cost.output_cost_usd).toBe(0.0022);
    expect(cost.reasoning_output_cost_usd).toBeNull();
    expect(cost.total_cost_usd).toBe(0.0033);
  });

  it('calculates Anthropic catalog cache costs from OTel aggregate input usage', () => {
    const cost = calculateModelCost({
      providerId: 'anthropic',
      responseModel: 'claude-haiku-4.5',
      usage: {
        input_tokens: 23,
        output_tokens: 4,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: 7,
        cache_read_input_tokens: 11,
      },
    });

    expect(cost.input_cost_usd).toBe(0.000005);
    expect(cost.output_cost_usd).toBe(0.00002);
    expect(cost.cache_creation_input_cost_usd).toBe(0.00000875);
    expect(cost.cache_read_input_cost_usd).toBe(0.0000011);
    expect(cost.total_cost_usd).toBe(0.00003485);
  });

  it('prefers provided costs over calculated costs', () => {
    const cost = calculateModelCost({
      providerId: 'openai',
      responseModel: 'gpt-4o',
      usage: {
        input_tokens: 1_000,
        output_tokens: 500,
        reasoning_output_tokens: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
      attributes: {
        'gen_ai.usage.cost.input': 0.1,
        'gen_ai.usage.cost.output': 0.2,
      },
    });

    expect(cost.pricing_source).toBe('provided');
    expect(cost.total_cost_usd).toBe(0.3);
  });

  it('keeps default model price definitions structurally valid', () => {
    const models = listDefaultModelPrices();
    const ids = new Set(models.map((model) => model.id));
    const modelIds = models.map((model) => model.modelId);
    const catalogIds = models.map((model) => model.catalogId);

    expect(ids.size).toBe(models.length);
    expect(new Set(modelIds).size).toBe(modelIds.length);
    expect(modelIds.every((modelId) => !modelId.includes('/'))).toBe(true);
    expect(catalogIds.every((catalogId) => catalogId?.includes('/'))).toBe(true);
    expect(models.every((model) => model.providerId === null)).toBe(true);
  });

  it('returns model ids for provider-qualified catalog matches', () => {
    expect(findModelPrice('glm-5.2', { providerId: 'zai' })?.model.modelId).toBe('glm-5.2');
    expect(findModelPrice('gemini-2.5-flash', { providerId: 'gemini' })?.model.modelId).toBe(
      'gemini-2.5-flash',
    );
    expect(findModelPrice('qwen3.6-plus', { providerId: 'qwen' })?.model.modelId).toBe(
      'qwen3.6-plus',
    );
    expect(findModelPrice('kimi-k2.5', { providerId: 'kimi' })?.model.modelId).toBe('kimi-k2.5');
  });

  it('rejects ambiguous default matches instead of depending on array order', () => {
    const ambiguous: ModelPrice[] = [
      {
        id: 'first',
        modelId: 'kimi-k2.7-code',
        providerId: null,
        catalogId: null,
        source: 'default',
        baseModelPriceId: null,
        pricingTiers: [
          {
            id: 'first_default',
            name: 'First',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: { input: 0.000001 },
          },
        ],
      },
      {
        id: 'second',
        modelId: 'kimi-k2.7-code',
        providerId: null,
        catalogId: null,
        source: 'default',
        baseModelPriceId: null,
        pricingTiers: [
          {
            id: 'second_default',
            name: 'Second',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: { input: 0.000002 },
          },
        ],
      },
    ];

    expect(findModelPrice('kimi-k2.7-code', { models: ambiguous })).toBeNull();
  });
});
