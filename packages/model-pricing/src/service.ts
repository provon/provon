import type { OTelSpan } from '@provon/telemetry-schema';
import { MODEL_PRICES as DEFAULT_MODEL_PRICES } from './catalog/index.js';
import { normalizeModelId, normalizeProviderId } from './matcher.js';
import type {
  ModelCostInput,
  ModelMatch,
  ModelPrice,
  PricingTier,
  PricingTierCondition,
  ProjectModelPriceRecord,
  UsageCostBreakdown,
} from './types.js';

interface ModelPriceReference {
  modelId: string;
  providerId: string | null;
}

interface ModelPriceIndex {
  defaultsByModelId: ReadonlyMap<string, readonly ModelPrice[]>;
  scopedByProviderAndModel: ReadonlyMap<string, readonly ModelPrice[]>;
}

const MODEL_PRICE_INDEXES = new WeakMap<readonly ModelPrice[], ModelPriceIndex>();

function parseModelPriceReference(
  model: string,
  providerId?: string | null,
): ModelPriceReference | null {
  const value = model.trim();
  if (!value) return null;

  const explicitProviderId = providerId ? normalizeProviderId(providerId) : '';
  const separator = value.indexOf('/');
  if (separator > 0 && separator < value.length - 1) {
    return {
      providerId: explicitProviderId || normalizeProviderId(value.slice(0, separator)),
      modelId: normalizeModelId(value.slice(separator + 1)),
    };
  }

  return {
    providerId: explicitProviderId || null,
    modelId: normalizeModelId(value),
  };
}

function findModelPriceDefinition(
  models: readonly ModelPrice[],
  reference: ModelPriceReference,
): ModelPrice | null {
  const index = modelPriceIndex(models);
  const modelId = normalizeModelId(reference.modelId);
  const providerId = reference.providerId ? normalizeProviderId(reference.providerId) : null;
  if (providerId) {
    const scoped = index.scopedByProviderAndModel.get(matchKey(providerId, modelId));
    if (scoped) return uniqueMatch(scoped);
  }
  return uniqueMatch(index.defaultsByModelId.get(modelId));
}

function modelPriceIndex(models: readonly ModelPrice[]): ModelPriceIndex {
  const cached = MODEL_PRICE_INDEXES.get(models);
  if (cached) return cached;

  const defaultsByModelId = new Map<string, ModelPrice[]>();
  const scopedByProviderAndModel = new Map<string, ModelPrice[]>();
  for (const model of models) {
    const modelId = normalizeModelId(model.modelId);
    if (!modelId) continue;

    if (model.providerId) {
      append(
        scopedByProviderAndModel,
        matchKey(normalizeProviderId(model.providerId), modelId),
        model,
      );
    } else {
      append(defaultsByModelId, modelId, model);
    }
  }

  const index = { defaultsByModelId, scopedByProviderAndModel };
  MODEL_PRICE_INDEXES.set(models, index);
  return index;
}

function append(target: Map<string, ModelPrice[]>, key: string, model: ModelPrice): void {
  const entries = target.get(key) ?? [];
  entries.push(model);
  target.set(key, entries);
}

function uniqueMatch(models: readonly ModelPrice[] | undefined): ModelPrice | null {
  return models?.length === 1 ? models[0]! : null;
}

function matchKey(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}

const EMPTY_COST: UsageCostBreakdown = {
  input_cost_usd: null,
  output_cost_usd: null,
  reasoning_output_cost_usd: null,
  cache_creation_input_cost_usd: null,
  cache_read_input_cost_usd: null,
  total_cost_usd: null,
  cost_details: {},
  model_price_id: null,
  matched_model_name: null,
  pricing_tier_id: null,
  pricing_tier_name: null,
  pricing_source: 'unmatched',
};

const USAGE_BUCKETS = [
  {
    usageKey: 'input' as const,
    costKey: 'input_cost_usd' as const,
    tokenKeys: ['input_tokens'],
    priceKeys: [
      'input',
      'input_tokens',
      'prompt_token_count',
      'promptTokenCount',
      'input_text_tokens',
      'input_text',
    ],
  },
  {
    usageKey: 'output' as const,
    costKey: 'output_cost_usd' as const,
    tokenKeys: ['output_tokens'],
    priceKeys: [
      'output',
      'output_tokens',
      'candidates_token_count',
      'candidatesTokenCount',
      'output_text_tokens',
      'output_text',
    ],
  },
  {
    usageKey: 'reasoning_output' as const,
    costKey: 'reasoning_output_cost_usd' as const,
    tokenKeys: ['reasoning_output_tokens'],
    priceKeys: [
      'output_reasoning',
      'output_reasoning_tokens',
      'reasoning_output_tokens',
      'thoughts_token_count',
      'thoughtsTokenCount',
    ],
  },
  {
    usageKey: 'cache_creation_input' as const,
    costKey: 'cache_creation_input_cost_usd' as const,
    tokenKeys: ['cache_creation_input_tokens'],
    priceKeys: ['input_cache_creation', 'cache_creation_input_tokens'],
  },
  {
    usageKey: 'cache_read_input' as const,
    costKey: 'cache_read_input_cost_usd' as const,
    tokenKeys: ['cache_read_input_tokens'],
    priceKeys: [
      'input_cache_read',
      'cache_read_input_tokens',
      'input_cached_tokens',
      'input_cached_text_tokens',
    ],
  },
] as const;

type UsageBucket = (typeof USAGE_BUCKETS)[number];
type UsageKey = UsageBucket['usageKey'];

const INCLUDED_DETAIL_BUCKETS: Partial<Record<UsageKey, readonly UsageKey[]>> = {
  input: ['cache_creation_input', 'cache_read_input'],
  output: ['reasoning_output'],
};

const PRICING_TIER_CONDITION_REGEXES = new WeakMap<PricingTierCondition, RegExp | null>();

export function calculateModelCost(
  input: ModelCostInput,
  opts: { models?: readonly ModelPrice[] } = {},
): UsageCostBreakdown {
  const provided = providedCostFromAttributes(input.attributes);
  if (provided) return provided;

  const observedModel = input.responseModel ?? input.requestModel;
  if (!observedModel) return { ...EMPTY_COST };

  const usage = usageDetails(input.usage);
  const match = findModelPrice(observedModel, {
    providerId: input.providerId,
    usageDetails: usage,
    models: opts.models,
  });
  if (!match) return { ...EMPTY_COST };

  return calculateUsageCost(match, usage);
}

export function enrichSpanWithModelCost(span: OTelSpan): OTelSpan {
  const genAi = span.gen_ai;
  if (!genAi) return span;
  if (genAi.cost?.total_cost_usd !== null && genAi.cost?.total_cost_usd !== undefined) return span;
  if (genAi.cost?.pricing_source && genAi.cost.pricing_source !== 'unmatched') return span;
  const cost = calculateModelCost({
    providerId: genAi.provider_name,
    requestModel: genAi.request.model,
    responseModel: genAi.response.model,
    usage: genAi.usage,
    attributes: span.attributes,
  });
  return {
    ...span,
    gen_ai: {
      ...genAi,
      cost,
    },
  };
}

export function findModelPrice(
  observedModel: string,
  opts: {
    providerId?: string | null;
    usageDetails?: Record<string, number>;
    models?: readonly ModelPrice[];
  } = {},
): ModelMatch | null {
  const reference = parseModelPriceReference(observedModel, opts.providerId);
  if (!reference) return null;
  const model = findModelPriceDefinition(opts.models ?? DEFAULT_MODEL_PRICES, reference);
  if (!model) return null;
  const pricingTier = matchPricingTier(model.pricingTiers, opts.usageDetails ?? {});
  if (!pricingTier) return null;
  return {
    model,
    pricingTier,
    source:
      model.source === 'project_override' || model.source === 'project_custom'
        ? 'custom'
        : 'default',
  };
}

export function listDefaultModelPrices(): readonly ModelPrice[] {
  return DEFAULT_MODEL_PRICES;
}

export function resolveProjectModelPrices(
  projectModels: readonly ProjectModelPriceRecord[] = [],
  opts: { defaults?: readonly ModelPrice[] } = {},
): readonly ModelPrice[] {
  const defaults = opts.defaults ?? DEFAULT_MODEL_PRICES;
  if (projectModels.length === 0) return defaults;

  const result = new Map<string, ModelPrice>();
  for (const model of defaults) {
    result.set(model.id, model);
  }

  for (const model of projectModels) {
    const base =
      model.source === 'project_override' && model.baseModelPriceId
        ? result.get(model.baseModelPriceId)
        : null;
    const entry: ModelPrice = {
      ...model,
      catalogId: base?.catalogId ?? null,
    };
    if (model.source === 'project_override' && model.baseModelPriceId) {
      result.set(model.baseModelPriceId, entry);
      result.set(model.id, entry);
    } else {
      result.set(model.id, entry);
    }
  }

  return [...new Map([...result.values()].map((model) => [model.id, model])).values()];
}

function matchPricingTier(
  pricingTiers: readonly PricingTier[],
  usage: Record<string, number>,
): PricingTier | null {
  const nonDefault = [...pricingTiers]
    .filter((tier) => !tier.isDefault)
    .sort((a, b) => a.priority - b.priority);
  for (const tier of nonDefault) {
    if (
      tier.conditions.length > 0 &&
      tier.conditions.every((condition) => conditionMatches(condition, usage))
    ) {
      return tier;
    }
  }
  return pricingTiers.find((tier) => tier.isDefault) ?? null;
}

function calculateUsageCost(match: ModelMatch, usage: Record<string, number>): UsageCostBreakdown {
  const details: Record<string, number> = {};
  const bucketCosts = new Map<string, number>();
  const priceEntries = new Map<UsageKey, readonly [string, number]>();

  for (const bucket of USAGE_BUCKETS) {
    if (usageUnits(bucket, usage) <= 0) continue;
    const priceEntry = findPriceEntry(bucket, match.pricingTier.prices);
    if (!priceEntry) continue;
    priceEntries.set(bucket.usageKey, priceEntry);
  }

  for (const bucket of USAGE_BUCKETS) {
    const priceEntry = priceEntries.get(bucket.usageKey);
    if (!priceEntry) continue;
    const units = chargeableUnits(bucket, usage, priceEntries);
    if (units <= 0) continue;
    const [priceKey, price] = priceEntry;
    const cost = roundCost(units * price);
    details[bucket.usageKey] = cost;
    details[priceKey] = cost;
    bucketCosts.set(bucket.costKey, cost);
  }

  if (typeof match.pricingTier.prices['total'] === 'number') {
    const totalTokens = totalUsageUnits(usage);
    if (totalTokens > 0) details.total = roundCost(totalTokens * match.pricingTier.prices['total']);
  }

  const total =
    details.total ??
    (Object.values(details).length === 0
      ? null
      : roundCost([...bucketCosts.values()].reduce((sum, cost) => sum + cost, 0)));
  if (total !== null) details.total = total;

  return {
    input_cost_usd: bucketCosts.get('input_cost_usd') ?? null,
    output_cost_usd: bucketCosts.get('output_cost_usd') ?? null,
    reasoning_output_cost_usd: bucketCosts.get('reasoning_output_cost_usd') ?? null,
    cache_creation_input_cost_usd: bucketCosts.get('cache_creation_input_cost_usd') ?? null,
    cache_read_input_cost_usd: bucketCosts.get('cache_read_input_cost_usd') ?? null,
    total_cost_usd: total,
    cost_details: details,
    model_price_id: match.model.id,
    matched_model_name: match.model.modelId,
    pricing_tier_id: match.pricingTier.id,
    pricing_tier_name: match.pricingTier.name,
    pricing_source: match.source,
  };
}

function findPriceEntry(
  bucket: UsageBucket,
  prices: Record<string, number>,
): readonly [string, number] | null {
  for (const key of bucket.priceKeys) {
    const price = prices[key];
    if (typeof price === 'number' && Number.isFinite(price)) return [key, price];
  }
  return null;
}

function usageUnits(bucket: UsageBucket, usage: Record<string, number>): number {
  return bucket.tokenKeys.reduce((sum, key) => sum + (usage[key] ?? 0), 0);
}

function chargeableUnits(
  bucket: UsageBucket,
  usage: Record<string, number>,
  priceEntries: ReadonlyMap<UsageKey, readonly [string, number]>,
): number {
  const includedDetails = INCLUDED_DETAIL_BUCKETS[bucket.usageKey] ?? [];
  const includedUnits = includedDetails.reduce((sum: number, usageKey: UsageKey) => {
    if (!priceEntries.has(usageKey)) return sum;
    const detailBucket = USAGE_BUCKETS.find((candidate) => candidate.usageKey === usageKey);
    return detailBucket ? sum + usageUnits(detailBucket, usage) : sum;
  }, 0);
  return Math.max(0, usageUnits(bucket, usage) - includedUnits);
}

function totalUsageUnits(usage: Record<string, number>): number {
  const input =
    usage.input_tokens ??
    (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const output = usage.output_tokens ?? usage.reasoning_output_tokens ?? 0;
  return input + output;
}

function providedCostFromAttributes(
  attributes: Record<string, unknown> | undefined,
): UsageCostBreakdown | null {
  if (!attributes) return null;
  const details = {
    input: numberAttr(attributes, ['gen_ai.usage.cost.input', 'gen_ai.cost.input']),
    output: numberAttr(attributes, ['gen_ai.usage.cost.output', 'gen_ai.cost.output']),
    reasoning_output: numberAttr(attributes, [
      'gen_ai.usage.cost.reasoning_output',
      'gen_ai.cost.reasoning_output',
    ]),
    cache_creation_input: numberAttr(attributes, [
      'gen_ai.usage.cost.cache_creation_input',
      'gen_ai.cost.cache_creation_input',
    ]),
    cache_read_input: numberAttr(attributes, [
      'gen_ai.usage.cost.cache_read_input',
      'gen_ai.cost.cache_read_input',
    ]),
    total: numberAttr(attributes, [
      'gen_ai.usage.cost.total',
      'gen_ai.cost.total',
      'llm.usage.cost',
      'cost_usd',
    ]),
  };
  const hasProvided = Object.values(details).some((value) => value !== null);
  if (!hasProvided) return null;
  const total =
    details.total ??
    sumNullable([
      details.input,
      details.output,
      details.reasoning_output,
      details.cache_creation_input,
      details.cache_read_input,
    ]);
  const costDetails = Object.fromEntries(
    Object.entries({ ...details, total }).filter(([, value]) => value !== null),
  ) as Record<string, number>;
  return {
    input_cost_usd: details.input,
    output_cost_usd: details.output,
    reasoning_output_cost_usd: details.reasoning_output,
    cache_creation_input_cost_usd: details.cache_creation_input,
    cache_read_input_cost_usd: details.cache_read_input,
    total_cost_usd: total,
    cost_details: costDetails,
    model_price_id: null,
    matched_model_name: null,
    pricing_tier_id: null,
    pricing_tier_name: null,
    pricing_source: 'provided',
  };
}

function usageDetails(usage: ModelCostInput['usage']): Record<string, number> {
  return Object.fromEntries(
    Object.entries({
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      reasoning_output_tokens: usage.reasoning_output_tokens,
      cache_creation_input_tokens: usage.cache_creation_input_tokens,
      cache_read_input_tokens: usage.cache_read_input_tokens,
    }).filter(([, value]) => typeof value === 'number' && Number.isFinite(value) && value > 0),
  ) as Record<string, number>;
}

function conditionMatches(condition: PricingTierCondition, usage: Record<string, number>): boolean {
  const regex = pricingTierConditionRegex(condition);
  if (!regex) return false;
  const sum = Object.entries(usage).reduce(
    (acc, [key, value]) => (regex.test(key) ? acc + value : acc),
    0,
  );
  switch (condition.operator) {
    case 'gt':
      return sum > condition.value;
    case 'gte':
      return sum >= condition.value;
    case 'lt':
      return sum < condition.value;
    case 'lte':
      return sum <= condition.value;
    case 'eq':
      return sum === condition.value;
    case 'neq':
      return sum !== condition.value;
  }
}

function pricingTierConditionRegex(condition: PricingTierCondition): RegExp | null {
  const cached = PRICING_TIER_CONDITION_REGEXES.get(condition);
  if (cached !== undefined || PRICING_TIER_CONDITION_REGEXES.has(condition)) return cached ?? null;
  const flags = condition.caseSensitive ? '' : 'i';
  const regex = compileRegex(condition.usageDetailPattern, flags);
  PRICING_TIER_CONDITION_REGEXES.set(condition, regex);
  return regex;
}

function compileRegex(source: string, flags: string): RegExp | null {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

function numberAttr(attributes: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function sumNullable(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : roundCost(present.reduce((sum, value) => sum + value, 0));
}

function roundCost(value: number): number {
  return Number(value.toPrecision(12));
}
