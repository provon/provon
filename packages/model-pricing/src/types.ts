import type { GenAIUsage } from '@provon/telemetry-schema';

export interface ModelCatalogEntry {
  id: string;
  label: string;
  category?: string;
  tags?: readonly string[];
}

export type ModelPricingSource = 'default' | 'custom' | 'provided' | 'unmatched';
export type ModelPriceDefinitionSource = 'default' | 'org_override' | 'org_custom';

export type PricingTierOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';

export interface PricingTierCondition {
  usageDetailPattern: string;
  operator: PricingTierOperator;
  value: number;
  caseSensitive?: boolean;
}

export interface PricingTier {
  id: string;
  name: string;
  isDefault: boolean;
  priority: number;
  conditions: PricingTierCondition[];
  prices: Record<string, number>;
}

export interface ModelPrice {
  id: string;
  /** Exact, provider-independent model identifier used by the default price rule. */
  modelId: string;
  /** Optional provider scope. Null means the price is the default for this model ID. */
  providerId: string | null;
  /** Source catalog identity used for discovery and grouping, never for price matching. */
  catalogId: string | null;
  pricingTiers: PricingTier[];
  source: ModelPriceDefinitionSource;
  baseModelPriceId: string | null;
}

export interface ModelMatch {
  model: ModelPrice;
  pricingTier: PricingTier;
  source: Exclude<ModelPricingSource, 'provided' | 'unmatched'>;
}

export interface UsageCostBreakdown {
  input_cost_usd: number | null;
  output_cost_usd: number | null;
  reasoning_output_cost_usd: number | null;
  cache_creation_input_cost_usd: number | null;
  cache_read_input_cost_usd: number | null;
  total_cost_usd: number | null;
  cost_details: Record<string, number>;
  model_price_id: string | null;
  matched_model_name: string | null;
  pricing_tier_id: string | null;
  pricing_tier_name: string | null;
  pricing_source: ModelPricingSource;
}

export interface ModelCostInput {
  providerId?: string | null;
  requestModel?: string | null;
  responseModel?: string | null;
  usage: GenAIUsage;
  attributes?: Record<string, unknown>;
}

export interface ModelPriceListInput {
  organizationId: string;
  providerId?: string | null;
}

export interface ModelPriceUpsertInput extends ModelPriceListInput {
  id?: string | null;
  providerId: string | null;
  modelId: string;
  pricingTiers: PricingTier[];
  baseModelPriceId?: string | null;
}

export interface ModelPriceDeleteInput {
  organizationId: string;
  id: string;
}

export type OrganizationModelPriceRecord = Omit<ModelPrice, 'catalogId'> & {
  organizationId: string;
  source: Exclude<ModelPriceDefinitionSource, 'default'>;
  baseModelPriceId: string | null;
  createdAt: number;
  updatedAt: number;
};

export interface ModelPricingStore {
  list(input: ModelPriceListInput): Promise<OrganizationModelPriceRecord[]>;
  upsert(input: ModelPriceUpsertInput): Promise<OrganizationModelPriceRecord>;
  delete(input: ModelPriceDeleteInput): Promise<void>;
  reset(input: ModelPriceDeleteInput): Promise<void>;
}
