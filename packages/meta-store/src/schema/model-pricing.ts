import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { ModelPriceDefinitionSource, PricingTierCondition } from '@provon/model-pricing/types';
import { organizations, projects } from './tenancy.js';

export const modelPricingDefinitions = sqliteTable(
  'model_pricing_definitions',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    providerId: text('provider_id'),
    modelId: text('model_id').notNull(),
    normalizedModelId: text('normalized_model_id').notNull(),
    source: text('source').$type<Exclude<ModelPriceDefinitionSource, 'default'>>().notNull(),
    baseModelPriceId: text('base_model_price_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    projectProviderIdx: index('idx_model_pricing_definitions_project_provider_id').on(
      table.projectId,
      table.providerId,
    ),
    projectModelIdx: index('idx_model_pricing_definitions_project_model_id').on(
      table.projectId,
      table.normalizedModelId,
    ),
    projectBaseUnique: uniqueIndex('idx_model_pricing_definitions_project_base_unique')
      .on(table.projectId, table.baseModelPriceId)
      .where(sql`${table.baseModelPriceId} IS NOT NULL`),
    projectProviderModelUnique: uniqueIndex(
      'idx_model_pricing_definitions_project_provider_model_unique',
    ).on(table.projectId, table.providerId, table.normalizedModelId),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    sourceCheck: check(
      'model_pricing_definitions_source_check',
      sql`${table.source} in ('project_override', 'project_custom')`,
    ),
    customProviderCheck: check(
      'model_pricing_definitions_custom_provider_check',
      sql`${table.source} <> 'project_custom' OR ${table.providerId} IS NOT NULL`,
    ),
  }),
);

export const modelPricingTiers = sqliteTable(
  'model_pricing_tiers',
  {
    id: text('id').primaryKey(),
    definitionId: text('definition_id')
      .notNull()
      .references(() => modelPricingDefinitions.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    name: text('name').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    priority: integer('priority').notNull().default(0),
    conditionsJson: text('conditions_json', {
      mode: 'json',
    })
      .$type<PricingTierCondition[]>()
      .notNull()
      .default([]),
  },
  (table) => ({
    // The default tier is the fallback and never participates in conditional
    // tier priority ordering, so it keeps priority 0 while conditional tiers
    // order independently starting at 0. Uniqueness therefore applies to
    // conditional tiers only.
    definitionPriorityUnique: uniqueIndex('idx_model_pricing_tiers_definition_priority')
      .on(table.definitionId, table.priority)
      .where(sql`${table.isDefault} = 0`),
    definitionNameUnique: uniqueIndex('idx_model_pricing_tiers_definition_name').on(
      table.definitionId,
      table.name,
    ),
  }),
);

export const modelPricingPrices = sqliteTable(
  'model_pricing_prices',
  {
    id: text('id').primaryKey(),
    tierId: text('tier_id')
      .notNull()
      .references(() => modelPricingTiers.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    usageType: text('usage_type').notNull(),
    priceUsdNanos: integer('price_usd_nanos').notNull(),
  },
  (table) => ({
    tierUsageUnique: uniqueIndex('idx_model_pricing_prices_tier_usage').on(
      table.tierId,
      table.usageType,
    ),
    priceCheck: check('model_pricing_prices_price_check', sql`${table.priceUsdNanos} >= 0`),
  }),
);
