import type { ModelPrice } from './types.js';

/**
 * Hand-maintained prices for System One decision models, which models.dev does
 * not catalog. Rates are USD per token and bill input only; decision models
 * return typed answers instead of generated tokens.
 *
 * Sources (2026-11-30): docs.liquid.ai decision models, docs.fastino.ai pricing,
 * docs.typesafe.ai models, docs.subq.ai models.
 */
export const DECISION_MODEL_PRICES: readonly ModelPrice[] = [
  {
    id: 'catalog_liquid_d1_2',
    modelId: 'd1.2',
    providerId: null,
    catalogId: 'liquid/d1.2',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_liquid_d1_2_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 2e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_liquid_d1_2_ultra',
    modelId: 'd1.2-ultra',
    providerId: null,
    catalogId: 'liquid/d1.2-ultra',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_liquid_d1_2_ultra_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4.2e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_fastino_glide',
    modelId: 'glide',
    providerId: null,
    catalogId: 'fastino/glide',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_fastino_glide_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_typesafe_jev_latest',
    modelId: 'jev-latest',
    providerId: null,
    catalogId: 'typesafe/jev-latest',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_typesafe_jev_latest_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4.2e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_typesafe_jev_1_14_0',
    modelId: 'jev-1.14.0',
    providerId: null,
    catalogId: 'typesafe/jev-1.14.0',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_typesafe_jev_1_14_0_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4.2e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_subq_subq_snap_1_2',
    modelId: 'subq-snap-1.2',
    providerId: null,
    catalogId: 'subq/subq-snap-1.2',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_subq_subq_snap_1_2_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4e-8, output: 0 },
      },
    ],
  },
  {
    id: 'catalog_subq_subq_snap_latest',
    modelId: 'subq-snap-latest',
    providerId: null,
    catalogId: 'subq/subq-snap-latest',
    source: 'default',
    baseModelPriceId: null,
    pricingTiers: [
      {
        id: 'catalog_subq_subq_snap_latest_tier_default',
        name: 'Provon',
        isDefault: true,
        priority: 0,
        conditions: [],
        prices: { input: 4e-8, output: 0 },
      },
    ],
  },
];
