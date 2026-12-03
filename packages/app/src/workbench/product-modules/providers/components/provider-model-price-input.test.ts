import { describe, expect, it } from 'vitest';
import { modelPriceFormInput } from './provider-model-price-input.js';

describe('modelPriceFormInput', () => {
  it('normalizes pricing form values into API units', () => {
    const formData = new FormData();
    formData.set('modelPriceId', 'price_1');
    formData.set('providerId', 'openai');
    formData.set('modelId', '  gpt-4.1  ');
    formData.set('price_input', '2.5');
    formData.set('price_output', '10');

    expect(modelPriceFormInput(formData)).toEqual({
      modelPriceId: 'price_1',
      input: {
        providerId: 'openai',
        modelId: 'gpt-4.1',
        baseModelPriceId: null,
        pricingTiers: [
          {
            id: 'default',
            name: 'Standard',
            isDefault: true,
            priority: 0,
            conditions: [],
            prices: {
              input: 0.0000025,
              output: 0.00001,
            },
          },
        ],
      },
    });
  });

  it('requires at least one valid price', () => {
    const formData = new FormData();
    formData.set('providerId', 'openai');
    formData.set('modelId', 'gpt-4.1');

    expect(() => modelPriceFormInput(formData)).toThrow('At least one price is required');
  });
});
