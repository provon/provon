/**
 * Read-only price feed derived from the in-repo catalog.
 *
 * This module does not fetch upstream prices. It reads MODEL_PRICES / MODEL_CATALOG
 * already imported from `catalog/` and normalizes them into a per-1M-token USD
 * feed suitable for static sites, docs, and local build-time consumption.
 *
 * Semantics:
 *   - Prices are USD per 1,000,000 tokens (the catalog stores USD per token float;
 *     we multiply by 1e6 once at the boundary).
 *   - Canonical buckets: input, output, output_reasoning, input_cache_read,
 *     input_cache_creation. Aliases accepted by `service.ts` are folded into the
 *     canonical bucket here.
 *   - A bucket the catalog does not price for a model is `null` (unavailable),
 *     never `0`.
 *   - Conditional (non-default) tiers are emitted with their conditions intact so
 *     consumers do not mistake them for a flat universal rate.
 *   - The feed is deterministic: `buildPriceFeed()` over the same catalog input
 *     always returns the same object, and `version` is a stable hash of the prices.
 */
import { MODEL_CATALOG, MODEL_PRICES } from './catalog/index.js';
import type { ModelPrice, PricingTier } from './types.js';

/** Canonical bucket keys emitted by the feed. */
export type FeedBucket =
  | 'input'
  | 'output'
  | 'output_reasoning'
  | 'input_cache_read'
  | 'input_cache_creation';

const BUCKET_ALIASES: Readonly<Record<FeedBucket, readonly string[]>> = {
  input: [
    'input',
    'input_tokens',
    'prompt_token_count',
    'promptTokenCount',
    'input_text_tokens',
    'input_text',
  ],
  output: [
    'output',
    'output_tokens',
    'candidates_token_count',
    'candidatesTokenCount',
    'output_text_tokens',
    'output_text',
  ],
  output_reasoning: [
    'output_reasoning',
    'output_reasoning_tokens',
    'reasoning_output_tokens',
    'thoughts_token_count',
    'thoughtsTokenCount',
  ],
  input_cache_read: [
    'input_cache_read',
    'cache_read_input_tokens',
    'input_cached_tokens',
    'input_cached_text_tokens',
  ],
  input_cache_creation: ['input_cache_creation', 'cache_creation_input_tokens'],
};

const BUCKET_KEYS: readonly FeedBucket[] = [
  'input',
  'output',
  'output_reasoning',
  'input_cache_read',
  'input_cache_creation',
];

/** Per-1M USD rates for one tier. A missing bucket is null (unavailable). */
export type FeedTierRates = Record<FeedBucket, number | null>;

export interface FeedCondition {
  usageDetailPattern: string;
  operator: PricingTier['conditions'][number]['operator'];
  value: number;
}

export interface FeedTier {
  id: string;
  name: string;
  isDefault: boolean;
  priority: number;
  conditions: FeedCondition[];
  /** Per-1M USD rates. Buckets not priced by this tier are null. */
  rates: FeedTierRates;
}

export interface FeedModel {
  /** Canonical catalog_ id, e.g. "catalog_deepseek_deepseek_r1". */
  modelPriceId: string;
  /** Unqualified model id, e.g. "deepseek-r1". */
  modelId: string;
  /** Provider scope. null = unscoped default. */
  providerId: string | null;
  /** Source catalog identity, e.g. "deepseek/deepseek-r1". */
  catalogId: string | null;
  /** Human label from MODEL_CATALOG when present. */
  label: string | null;
  /** Default tier rates (the tier with isDefault=true). */
  defaultRates: FeedTierRates;
  /** Conditional tiers with their conditions intact. Empty if none. */
  conditionalTiers: FeedTier[];
}

export interface PriceFeed {
  /** Deterministic hash of the underlying MODEL_PRICES array. */
  version: string;
  /** Constant identifying the source of truth. */
  source: 'provon-catalog';
  /** All default models from the in-repo catalog. */
  models: FeedModel[];
}

const TOKENS_PER_RATE_UNIT = 1_000_000;

function nullRates(): FeedTierRates {
  return {
    input: null,
    output: null,
    output_reasoning: null,
    input_cache_read: null,
    input_cache_creation: null,
  };
}

function normalizeTier(tier: PricingTier): FeedTier {
  const rates = nullRates();
  for (const bucket of BUCKET_KEYS) {
    for (const alias of BUCKET_ALIASES[bucket]) {
      const v = tier.prices[alias];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        rates[bucket] = v * TOKENS_PER_RATE_UNIT;
        break;
      }
    }
  }
  return {
    id: tier.id,
    name: tier.name,
    isDefault: tier.isDefault,
    priority: tier.priority,
    conditions: tier.conditions.map((c) => ({
      usageDetailPattern: c.usageDetailPattern,
      operator: c.operator,
      value: c.value,
    })),
    rates,
  };
}

function buildVersionHash(models: readonly ModelPrice[]): string {
  // FNV-1a 64-bit hash over a stable JSON serialization of prices.
  // Deterministic across runs; not cryptographic.
  const payload = JSON.stringify(
    models.map((m) => [
      m.id,
      m.modelId,
      m.providerId,
      m.catalogId,
      m.pricingTiers.map((t) => [t.id, t.isDefault, t.priority, t.conditions, t.prices]),
    ]),
  );
  let h1 = 0x811c9dc5 ^ 0x9e3779b9;
  let h2 = 0x01000193 ^ 0x85ebca6b;
  for (let i = 0; i < payload.length; i++) {
    const b = payload.charCodeAt(i) & 0xff;
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ b, 0x85ebca6b) >>> 0;
  }
  const toHex = (n: number) => n.toString(16).padStart(8, '0');
  return `${toHex(h1)}${toHex(h2)}`;
}

/**
 * Build the read-only price feed from the in-repo catalog.
 *
 * Pure function over the imported MODEL_PRICES / MODEL_CATALOG. No network,
 * no env, no filesystem.
 */
export function buildPriceFeed(
  opts: {
    models?: readonly ModelPrice[];
    catalog?: readonly { id: string; label: string }[];
  } = {},
): PriceFeed {
  const models = opts.models ?? MODEL_PRICES;
  const catalog = opts.catalog ?? MODEL_CATALOG;
  const labelByCatalogId = new Map<string, string>();
  for (const entry of catalog) {
    if (entry.id && entry.label) labelByCatalogId.set(entry.id, entry.label);
  }

  const feedModels: FeedModel[] = [];
  for (const m of models) {
    const defaultTier = m.pricingTiers.find((t) => t.isDefault) ?? m.pricingTiers[0];
    const conditionalTiers = m.pricingTiers
      .filter((t) => !t.isDefault)
      .sort((a, b) => a.priority - b.priority)
      .map(normalizeTier);
    feedModels.push({
      modelPriceId: m.id,
      modelId: m.modelId,
      providerId: m.providerId,
      catalogId: m.catalogId,
      label: m.catalogId ? (labelByCatalogId.get(m.catalogId) ?? null) : null,
      defaultRates: defaultTier ? normalizeTier(defaultTier).rates : nullRates(),
      conditionalTiers,
    });
  }

  return {
    version: buildVersionHash(models),
    source: 'provon-catalog',
    models: feedModels,
  };
}
