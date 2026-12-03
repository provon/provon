import type { ModelPricingDb } from '../db/scopes.js';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  createPricingTierId,
  createPricingTierPriceId,
  createProjectCustomModelPriceId,
  createProjectModelPriceOverrideId,
} from '@provon/model-pricing/model-price-ids';
import { normalizeModelId, normalizeProviderId } from '@provon/model-pricing/matcher';
import { usdNanosToUsd, usdToUsdNanos } from '@provon/model-pricing/usd-nanos';
import type {
  ModelPriceDeleteInput,
  ModelPriceListInput,
  ModelPriceUpsertInput,
  ModelPricingStore,
  PricingTier,
  ProjectModelPriceRecord,
} from '@provon/model-pricing/types';

import {
  modelPricingDefinitions,
  modelPricingPrices,
  modelPricingTiers,
} from '../schema/model-pricing.js';

export interface DrizzleModelPricingStoreOptions {
  db: ModelPricingDb;
  now?: () => number;
}

type MetaDbBatchItem = Parameters<ModelPricingDb['batch']>[0][number];
type MetaDbBatch = [MetaDbBatchItem, ...MetaDbBatchItem[]];

export class DrizzleModelPricingStore implements ModelPricingStore {
  private readonly now: () => number;

  constructor(
    private readonly db: ModelPricingDb,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  async list(input: ModelPriceListInput): Promise<ProjectModelPriceRecord[]> {
    const predicates = [
      eq(modelPricingDefinitions.orgId, input.organizationId),
      eq(modelPricingDefinitions.projectId, input.projectId),
    ];
    if (input.providerId) {
      predicates.push(eq(modelPricingDefinitions.providerId, input.providerId));
    }
    const definitions = await this.db
      .select()
      .from(modelPricingDefinitions)
      .where(and(...predicates))
      .orderBy(
        asc(modelPricingDefinitions.providerId),
        asc(modelPricingDefinitions.normalizedModelId),
      );
    if (definitions.length === 0) return [];
    const definitionIds = definitions.map((definition) => definition.id);

    const tiers = await this.db
      .select()
      .from(modelPricingTiers)
      .where(inArray(modelPricingTiers.definitionId, definitionIds))
      .orderBy(asc(modelPricingTiers.priority), asc(modelPricingTiers.name));
    const tierIds = tiers.map((tier) => tier.id);
    const prices =
      tierIds.length === 0
        ? []
        : await this.db
            .select()
            .from(modelPricingPrices)
            .where(inArray(modelPricingPrices.tierId, tierIds));

    const pricesByTier = groupBy(prices, (price) => price.tierId);
    const tiersByDefinition = groupBy(tiers, (tier) => tier.definitionId);

    return definitions.map((definition) => ({
      id: definition.id,
      organizationId: definition.orgId,
      projectId: definition.projectId,
      providerId: definition.providerId,
      modelId: definition.modelId,
      pricingTiers: (tiersByDefinition.get(definition.id) ?? []).map((tier) => ({
        id: tier.id,
        name: tier.name,
        isDefault: tier.isDefault,
        priority: tier.priority,
        conditions: tier.conditionsJson,
        prices: Object.fromEntries(
          (pricesByTier.get(tier.id) ?? []).map((price) => [
            price.usageType,
            usdNanosToUsd(price.priceUsdNanos),
          ]),
        ),
      })),
      source: definition.source,
      baseModelPriceId: definition.baseModelPriceId,
      createdAt: definition.createdAt,
      updatedAt: definition.updatedAt,
    }));
  }

  async upsert(input: ModelPriceUpsertInput): Promise<ProjectModelPriceRecord> {
    validatePricingTiers(input.pricingTiers);
    const now = this.now();
    const id =
      input.id ??
      (input.baseModelPriceId
        ? createProjectModelPriceOverrideId()
        : createProjectCustomModelPriceId());
    const existing = input.id
      ? await this.findDefinition(input.organizationId, input.projectId, input.id)
      : null;
    const createdAt = existing?.createdAt ?? now;
    const source: 'project_override' | 'project_custom' = input.baseModelPriceId
      ? 'project_override'
      : 'project_custom';
    const modelId = input.modelId.trim();
    const providerId = input.providerId ? normalizeProviderId(input.providerId) || null : null;
    if (!modelId || modelId.includes('/')) {
      throw new Error('Model id must be an unqualified identifier');
    }
    if (providerId?.includes('/')) {
      throw new Error('Provider id must be an unqualified identifier');
    }
    if (source === 'project_custom' && !providerId) {
      throw new Error('Custom model pricing requires a provider id');
    }

    const definitionValues = {
      providerId,
      modelId,
      normalizedModelId: normalizeModelId(modelId),
      source,
      baseModelPriceId: nullableString(input.baseModelPriceId),
      updatedAt: now,
    };
    const queries: MetaDbBatch = [
      existing
        ? this.db
            .update(modelPricingDefinitions)
            .set(definitionValues)
            .where(
              and(
                eq(modelPricingDefinitions.orgId, input.organizationId),
                eq(modelPricingDefinitions.projectId, input.projectId),
                eq(modelPricingDefinitions.id, id),
              ),
            )
        : this.db.insert(modelPricingDefinitions).values({
            id,
            orgId: input.organizationId,
            projectId: input.projectId,
            ...definitionValues,
            createdAt,
          }),
      this.db.delete(modelPricingTiers).where(eq(modelPricingTiers.definitionId, id)),
      ...this.tierReplacementQueries(id, input.pricingTiers),
    ];
    await this.db.batch(queries);

    const record = (
      await this.list({
        organizationId: input.organizationId,
        projectId: input.projectId,
        providerId,
      })
    ).find((entry) => entry.id === id);
    if (!record) throw new Error('Model pricing definition was not saved');
    return record;
  }

  async delete(input: ModelPriceDeleteInput): Promise<void> {
    await this.db
      .delete(modelPricingDefinitions)
      .where(
        and(
          eq(modelPricingDefinitions.orgId, input.organizationId),
          eq(modelPricingDefinitions.projectId, input.projectId),
          eq(modelPricingDefinitions.id, input.id),
        ),
      );
  }

  async reset(input: ModelPriceDeleteInput): Promise<void> {
    await this.delete(input);
  }

  private tierReplacementQueries(definitionId: string, tiers: PricingTier[]): MetaDbBatchItem[] {
    const queries: MetaDbBatchItem[] = [];
    for (const tier of tiers) {
      const tierId = tier.id || createPricingTierId();
      queries.push(
        this.db.insert(modelPricingTiers).values({
          id: tierId,
          definitionId,
          name: tier.name.trim() || 'Standard',
          isDefault: tier.isDefault,
          priority: tier.priority,
          conditionsJson: tier.conditions,
        }),
      );
      for (const [usageType, price] of Object.entries(tier.prices)) {
        queries.push(
          this.db.insert(modelPricingPrices).values({
            id: createPricingTierPriceId(),
            tierId,
            usageType,
            priceUsdNanos: usdToUsdNanos(price),
          }),
        );
      }
    }
    return queries;
  }

  private async findDefinition(organizationId: string, projectId: string, id: string) {
    return this.db
      .select()
      .from(modelPricingDefinitions)
      .where(
        and(
          eq(modelPricingDefinitions.orgId, organizationId),
          eq(modelPricingDefinitions.projectId, projectId),
          eq(modelPricingDefinitions.id, id),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }
}

export function createDrizzleModelPricingStore({
  db,
  now,
}: DrizzleModelPricingStoreOptions): ModelPricingStore {
  return new DrizzleModelPricingStore(db, now);
}

function nullableString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function validatePricingTiers(tiers: readonly PricingTier[]): void {
  if (tiers.length === 0) throw new Error('At least one pricing tier is required');
  const defaults = tiers.filter((tier) => tier.isDefault);
  if (defaults.length !== 1) throw new Error('Exactly one pricing tier must be default');
  const defaultTier = defaults[0];
  if (!defaultTier) throw new Error('Exactly one pricing tier must be default');
  if (defaultTier.priority !== 0) throw new Error('Default pricing tier priority must be 0');
  if (defaultTier.conditions.length > 0) {
    throw new Error('Default pricing tier cannot have conditions');
  }
  // The default tier is excluded from priority ordering; uniqueness is
  // enforced only across conditional tiers (partial index on is_default = 0).
  const conditionalPriorities = tiers
    .filter((tier) => !tier.isDefault)
    .map((tier) => tier.priority);
  if (new Set(conditionalPriorities).size !== conditionalPriorities.length) {
    throw new Error('Conditional pricing tiers must have distinct priorities');
  }
  for (const tier of tiers) {
    if (Object.keys(tier.prices).length === 0) {
      throw new Error(`Pricing tier "${tier.name}" must define at least one price`);
    }
    for (const [usageType, price] of Object.entries(tier.prices)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(usageType)) throw new Error(`Invalid usage type: ${usageType}`);
      if (!Number.isFinite(price) || price < 0) throw new Error(`Invalid price for ${usageType}`);
    }
  }
}

function groupBy<T, K>(values: readonly T[], key: (value: T) => K): Map<K, T[]> {
  const grouped = new Map<K, T[]>();
  for (const value of values) {
    const groupKey = key(value);
    const entries = grouped.get(groupKey) ?? [];
    entries.push(value);
    grouped.set(groupKey, entries);
  }
  return grouped;
}
