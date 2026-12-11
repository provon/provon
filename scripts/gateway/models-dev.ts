import type {
  ModelCatalogEntry,
  ModelPrice,
  PricingTier,
} from '../../packages/model-pricing/src/types.js';

interface TokenCost {
  input?: unknown;
  output?: unknown;
  cache_read?: unknown;
  cache_write?: unknown;
  tiers?: Array<TokenCost & { tier: { type: string; size: number } }>;
}

interface ModelsDevModel {
  id: string;
  name: string;
  type?: string;
  attachment?: boolean;
  reasoning?: boolean;
  tool_call?: boolean;
  structured_output?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  cost?: TokenCost;
}

/** Build only from models.dev's Vercel dataset; costs are USD per million tokens. */
export function buildModelsDevVercel(payload: unknown): {
  catalog: ModelCatalogEntry[];
  prices: ModelPrice[];
} {
  const provider = (payload as { vercel?: { models?: Record<string, ModelsDevModel> } })?.vercel;
  if (!provider?.models || typeof provider.models !== 'object' || Array.isArray(provider.models)) {
    throw new Error('models.dev response has no Vercel AI Gateway models');
  }
  const entries = Object.entries(provider.models).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) throw new Error('models.dev Vercel catalog is empty');

  const catalog: ModelCatalogEntry[] = [];
  const prices: ModelPrice[] = [];
  const priceIds = new Set<string>();
  const modelIds = new Set<string>();
  for (const [id, model] of entries) {
    if (
      !model ||
      model.id !== id ||
      !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(id) ||
      typeof model.name !== 'string' ||
      !model.name.trim()
    ) {
      throw new Error(`Invalid models.dev Vercel model: ${id}`);
    }
    const tags: string[] = [];
    if (model.reasoning) tags.push('reasoning');
    if (model.tool_call) tags.push('tools');
    if (model.structured_output) tags.push('structured-output');
    if (model.attachment) tags.push('file-input');
    if (model.modalities?.input?.includes('image')) tags.push('vision');
    if (typeof model.cost?.cache_read === 'number' || typeof model.cost?.cache_write === 'number') {
      tags.push('prompt-caching');
    }
    if (model.type === 'realtime') tags.push('realtime');
    catalog.push({
      id,
      label: model.name.trim(),
      category: categoryFromModel(model),
      ...(tags.length ? { tags: tags.sort() } : {}),
    });

    if (!model.cost) continue;
    const defaultPrices = perTokenPrices(model.cost);
    if (Object.keys(defaultPrices).length === 0) continue;
    const modelId = id.slice(id.indexOf('/') + 1);
    const priceId = `catalog_${id.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    if (priceIds.has(priceId) || modelIds.has(modelId.toLowerCase())) {
      throw new Error(`Model pricing id collision: ${id}`);
    }
    priceIds.add(priceId);
    modelIds.add(modelId.toLowerCase());
    const pricingTiers: PricingTier[] = [
      {
        id: `${priceId}_tier_default`,
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: defaultPrices,
      },
    ];
    const tiers = model.cost.tiers ?? [];
    const thresholds = new Set<number>();
    for (const tier of tiers) {
      if (
        tier?.tier?.type !== 'context' ||
        !Number.isSafeInteger(tier.tier.size) ||
        tier.tier.size <= 0 ||
        thresholds.has(tier.tier.size)
      ) {
        throw new Error(`Invalid models.dev price tier for ${id}`);
      }
      thresholds.add(tier.tier.size);
    }
    for (const [priority, tier] of [...tiers].sort((a, b) => b.tier.size - a.tier.size).entries()) {
      pricingTiers.push({
        id: `${priceId}_tier_context_${tier.tier.size}`,
        name: `Context >= ${tier.tier.size}`,
        isDefault: false,
        priority,
        conditions: [
          { usageDetailPattern: '^input_tokens$', operator: 'gte', value: tier.tier.size },
        ],
        prices: { ...defaultPrices, ...perTokenPrices(tier) },
      });
    }
    prices.push({
      id: priceId,
      modelId,
      providerId: null,
      catalogId: id,
      source: 'default',
      baseModelPriceId: null,
      pricingTiers,
    });
  }
  applyNativeModelAliases(catalog, prices);
  return { catalog, prices };
}

/**
 * models.dev publishes marketing ids, while some providers expose shorter
 * native ids. Keep those native ids in the generated catalog and price feed so
 * provider-qualified requests and cost attribution use the ids the provider
 * actually accepts.
 */
const NATIVE_MODEL_ALIASES = [
  {
    catalogId: 'deepseek/deepseek-v4.1-flash',
    nativeId: 'deepseek-flash',
    label: 'DeepSeek Flash',
  },
] as const;

function applyNativeModelAliases(catalog: ModelCatalogEntry[], prices: ModelPrice[]): void {
  for (const alias of NATIVE_MODEL_ALIASES) {
    if (catalog.some((entry) => entry.id === alias.catalogId)) {
      const source = catalog.find((entry) => entry.id === alias.catalogId)!;
      const catalogId = `${alias.catalogId.slice(0, alias.catalogId.indexOf('/'))}/${alias.nativeId}`;
      if (!catalog.some((entry) => entry.id === catalogId)) {
        catalog.push({ ...source, id: catalogId, label: alias.label });
      }
      const sourcePrice = prices.find((price) => price.catalogId === alias.catalogId);
      if (sourcePrice && !prices.some((price) => price.catalogId === catalogId)) {
        const priceId = `catalog_${catalogId.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
        prices.push({
          ...sourcePrice,
          id: priceId,
          modelId: alias.nativeId,
          catalogId,
          pricingTiers: sourcePrice.pricingTiers.map((tier) => ({
            ...tier,
            id: tier.id.replace(sourcePrice.id, priceId),
          })),
        });
      }
    }
  }
}

function perTokenPrices(cost: TokenCost): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [source, target] of [
    ['input', 'input'],
    ['output', 'output'],
    ['cache_read', 'input_cache_read'],
    ['cache_write', 'input_cache_creation'],
  ] as const) {
    const value = cost[source];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid models.dev token cost: ${source}`);
    }
    // Shift the decimal exponent once, avoiding division artifacts such as 0.95 / 1e6.
    const [coefficient, exponent = '0'] = String(value).split('e');
    result[target] = Number(`${coefficient}e${Number(exponent) - 6}`);
  }
  return result;
}

function categoryFromModel(model: ModelsDevModel): string {
  const categories: Record<string, string> = {
    embedding: 'embeddings',
    reranking: 'rerank',
    transcription: 'asr',
    speech: 'tts',
    image: 'image',
    video: 'video',
    realtime: 'audio',
    language: 'text',
  };
  if (model.type && categories[model.type]) return categories[model.type]!;
  const output = model.modalities?.output ?? [];
  if (output.includes('image')) return 'image';
  if (output.includes('video')) return 'video';
  if (output.includes('audio')) return 'audio';
  return 'text';
}
