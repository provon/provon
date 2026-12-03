import type { UpsertModelPriceInput } from '../client/model-pricing';

const PRICE_FIELDS = [
  'input',
  'output',
  'cache_read_input',
  'cache_creation_input',
  'output_reasoning',
] as const;

export interface ModelPriceFormInput {
  modelPriceId: string | null;
  input: UpsertModelPriceInput;
}

export function modelPriceFormInput(formData: FormData): ModelPriceFormInput {
  const providerId = optionalString(formData.get('providerId'));
  const modelId = requiredString(formData.get('modelId'), 'Model ID');
  const prices = Object.fromEntries(
    PRICE_FIELDS.flatMap((key) => {
      const price = pricePerToken(formData.get(`price_${key}`));
      return price === null ? [] : [[key, price]];
    }),
  );
  if (Object.keys(prices).length === 0) {
    throw new Error('At least one price is required');
  }

  return {
    modelPriceId: optionalString(formData.get('modelPriceId')),
    input: {
      providerId,
      modelId,
      baseModelPriceId: optionalString(formData.get('baseModelPriceId')),
      pricingTiers: [
        {
          id: optionalString(formData.get('tierId')) ?? 'default',
          name: optionalString(formData.get('tierName')) ?? 'Standard',
          isDefault: true,
          priority: 0,
          conditions: [],
          prices,
        },
      ],
    },
  };
}

function requiredString(value: FormDataEntryValue | null, label: string): string {
  const text = optionalString(value);
  if (text) return text;
  throw new Error(`${label} is required`);
}

function optionalString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text || null;
}

function pricePerToken(value: FormDataEntryValue | null): number | null {
  const text = optionalString(value);
  if (!text) return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('Prices must be non-negative numbers');
  }
  return parsed / 1_000_000;
}
