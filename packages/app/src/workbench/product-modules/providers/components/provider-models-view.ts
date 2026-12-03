import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { ModelPrice } from '@provon/model-pricing/types';

/** Provider identity used by model price rows and routing labels. */
export const providerConfig = {
  openai: { name: 'OpenAI', iconSlug: 'openai' },
  anthropic: { name: 'Anthropic', iconSlug: 'anthropic' },
  google: { name: 'Google', iconSlug: 'google' },
  xai: { name: 'xAI', iconSlug: 'xai' },
  deepseek: { name: 'DeepSeek', iconSlug: 'deepseek' },
  alibaba: { name: 'Alibaba', iconSlug: 'alibaba' },
  mistral: { name: 'Mistral', iconSlug: 'mistral' },
  moonshot: { name: 'Moonshot', iconSlug: 'moonshot' },
  moonshotai: { name: 'Moonshot', iconSlug: 'moonshot' },
  minimax: { name: 'MiniMax', iconSlug: 'minimax' },
  zai: { name: 'GLM', iconSlug: 'zai' },
  openrouter: { name: 'OpenRouter', iconSlug: 'openrouter' },
} as const satisfies Record<string, { name: string; iconSlug: string }>;

export function iconSrc(iconSlug: string | null | undefined): string | null {
  if (!iconSlug) return null;
  return `/icons/${iconSlug}.svg`;
}

/** Fields a price editor writes, in display order. */
export const editablePriceKeys = [
  ['input', 'Input'],
  ['output', 'Output'],
  ['cache_read_input', 'Cache read'],
  ['cache_creation_input', 'Cache write'],
  ['output_reasoning', 'Reasoning'],
] as const;

export function providerKeyReady(key: GatewayProviderKeyManagementRecord): boolean {
  if (!key.enabled) return false;
  return (
    key.authType !== 'byok' ||
    key.credentials.some((credential) => credential.enabled && credential.hasSecret)
  );
}

export function defaultTier(model: ModelPrice) {
  return model.pricingTiers.find((tier) => tier.isDefault) ?? model.pricingTiers[0];
}

export function getPriceValue(model: ModelPrice, key: string): number | null {
  const tier = defaultTier(model);
  if (!tier) return null;
  return tier.prices[key] ?? null;
}

export function pricePerMillionValue(model: ModelPrice, key: string): string {
  const value = getPriceValue(model, key);
  if (value === null || value === undefined) return '';
  const perMillion = value * 1_000_000;
  return String(Number(perMillion.toFixed(6)));
}

export function modelPriceId(model: ModelPrice): string {
  return model.source === 'project_custom' || model.source === 'project_override' ? model.id : '';
}

export function baseModelPriceId(model: ModelPrice): string {
  return model.source === 'default' ? model.id : (model.baseModelPriceId ?? '');
}

export function formatPrice(price: number | null): string {
  if (price === null || price === undefined) return '—';
  if (price === 0) return 'Free';
  return `$${(price * 1_000_000).toFixed(price * 1_000_000 < 1 ? 4 : 2)}`;
}
