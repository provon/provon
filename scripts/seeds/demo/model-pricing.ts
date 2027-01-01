import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import { listDefaultModelPrices } from '@provon/model-pricing/service';
import type { ModelPrice, PricingTier } from '@provon/model-pricing/types';
import type { ModelPricingSeedResult } from './seed-data.js';

const SEED_MODEL_PRICING_BASE_IDS = [
  'catalog_openai_gpt_6_2_sol',
  'catalog_openai_gpt_6_2_astra',
  'catalog_anthropic_claude_opus_5_5',
  'catalog_anthropic_claude_sonnet_5_5',
] as const;

export function seedModelPricingProfileIds(organizationId: string) {
  return {
    openaiGpt62Sol: seedModelPricingId(organizationId, 'openai-gpt-6.2-sol'),
    openaiGpt62Astra: seedModelPricingId(organizationId, 'openai-gpt-6.2-astra'),
    anthropicClaudeOpus: seedModelPricingId(organizationId, 'anthropic-claude-opus'),
    anthropicClaudeSonnet: seedModelPricingId(organizationId, 'anthropic-claude-sonnet'),
  } as const;
}

export async function seedModelPricing(
  db: MetaDb,
  organizationId: string,
  anchorMs: number,
): Promise<ModelPricingSeedResult> {
  const defaults = new Map(listDefaultModelPrices().map((model) => [model.id, model]));
  const seedModels = SEED_MODEL_PRICING_BASE_IDS.map((baseId, index) => {
    const model = defaults.get(baseId);
    if (!model) throw new Error(`Missing default model pricing definition ${baseId}`);
    return projectModelPrice(model, organizationId, anchorMs, index);
  });

  const definitionRows: Array<typeof metaSchema.modelPricingDefinitions.$inferInsert> =
    seedModels.map((model) => ({
      id: model.id,
      orgId: organizationId,
      providerId: model.providerId,
      modelId: model.modelId,
      normalizedModelId: normalizeModelId(model.modelId),
      source: 'org_override',
      baseModelPriceId: model.baseModelPriceId,
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    }));
  await db.insert(metaSchema.modelPricingDefinitions).values(definitionRows);
  const tiers: Array<typeof metaSchema.modelPricingTiers.$inferInsert> = seedModels.flatMap(
    (model) =>
      model.pricingTiers.map((tier) => ({
        id: tier.id,
        definitionId: model.id,
        name: tier.name,
        isDefault: tier.isDefault,
        priority: tier.priority,
        conditionsJson: tier.conditions,
      })),
  );
  await db.insert(metaSchema.modelPricingTiers).values(tiers);
  const prices: Array<typeof metaSchema.modelPricingPrices.$inferInsert> = seedModels.flatMap(
    (model) =>
      model.pricingTiers.flatMap((tier) =>
        Object.entries(tier.prices).map(([usageType, priceUsd]) => ({
          id: seedModelPricingPriceId(tier.id, usageType),
          tierId: tier.id,
          usageType,
          priceUsdNanos: usdToUsdNanos(priceUsd),
        })),
      ),
  );
  await db.insert(metaSchema.modelPricingPrices).values(prices);

  return {
    definitions: seedModels.length,
    tiers: seedModels.reduce((count, model) => count + model.pricingTiers.length, 0),
    prices: seedModels.reduce(
      (count, model) =>
        count +
        model.pricingTiers.reduce(
          (tierCount, tier) => tierCount + Object.keys(tier.prices).length,
          0,
        ),
      0,
    ),
  };
}

function projectModelPrice(
  model: ModelPrice,
  organizationId: string,
  anchorMs: number,
  index: number,
): ModelPrice & {
  baseModelPriceId: string;
  createdAt: number;
  updatedAt: number;
} {
  const id = seedDefinitionId(organizationId, model.id);
  const createdAt = anchorMs + (30 + index) * 60 * 60 * 1000;
  return {
    ...model,
    id,
    pricingTiers: model.pricingTiers.map((tier) =>
      projectPricingTier(tier, organizationId, model.id),
    ),
    baseModelPriceId: model.id,
    createdAt,
    updatedAt: createdAt + 60_000,
  };
}

function projectPricingTier(
  tier: PricingTier,
  organizationId: string,
  baseModelId: string,
): PricingTier {
  const tierId = seedHashId('mptr', [organizationId, baseModelId, tier.id]);
  return {
    ...tier,
    id: tierId,
    name: tier.name === 'Provon' ? 'Project override' : tier.name,
  };
}

function seedDefinitionId(organizationId: string, baseModelId: string): string {
  const profileIds = seedModelPricingProfileIds(organizationId);
  switch (baseModelId) {
    case 'catalog_openai_gpt_6_2_sol':
      return profileIds.openaiGpt62Sol;
    case 'catalog_openai_gpt_6_2_astra':
      return profileIds.openaiGpt62Astra;
    case 'catalog_anthropic_claude_opus_5_5':
      return profileIds.anthropicClaudeOpus;
    case 'catalog_anthropic_claude_sonnet_5_5':
      return profileIds.anthropicClaudeSonnet;
    default:
      return seedModelPricingId(organizationId, baseModelId);
  }
}

function seedModelPricingId(organizationId: string, value: string): string {
  return seedHashId('mpov', [organizationId, value]);
}

function seedModelPricingPriceId(tierId: string, usageType: string): string {
  return seedHashId('mppr', [tierId, usageType]);
}

function normalizeModelId(model: string): string {
  return model.trim().toLowerCase();
}

function usdToUsdNanos(value: number): number {
  return Math.round(value * 1_000_000_000);
}
