import { resolveOrganizationModelPrices } from '@provon/model-pricing/service';
import type {
  ModelPrice,
  ModelPricingStore,
  OrganizationModelPriceRecord,
} from '@provon/model-pricing/types';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { GATEWAY_PLUGIN_STATE, requireGatewayRequestContext, stateValue } from './state.js';

const MODEL_PRICING_CACHE_TTL_MS = 30_000;
const modelPricingCaches = new WeakMap<
  ModelPricingStore,
  Map<string, { expiresAt: number; models: readonly OrganizationModelPriceRecord[] }>
>();

export async function gatewayPricingModels(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): Promise<readonly ModelPrice[] | undefined> {
  if (ctx.state.has(GATEWAY_PLUGIN_STATE.modelPricing)) {
    return (
      stateValue<readonly ModelPrice[] | null>(ctx, GATEWAY_PLUGIN_STATE.modelPricing) ?? undefined
    );
  }
  const requestContext = requireGatewayRequestContext(ctx);
  const organizationModels = await cachedProjectModelPrices({
    store: input.opts.modelPricingStore,
    organizationId: requestContext.organizationId,
    nowMs: ctx.startedAtMs,
  });
  const models =
    organizationModels.length > 0 ? resolveOrganizationModelPrices(organizationModels) : undefined;
  ctx.state.set(GATEWAY_PLUGIN_STATE.modelPricing, models ?? null);
  return models;
}

async function cachedProjectModelPrices(input: {
  store?: ModelPricingStore;
  organizationId: string;
  nowMs: number;
}): Promise<readonly OrganizationModelPriceRecord[]> {
  if (!input.store) return [];
  let cache = modelPricingCaches.get(input.store);
  if (!cache) {
    cache = new Map();
    modelPricingCaches.set(input.store, cache);
  }
  const key = input.organizationId;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > input.nowMs) return cached.models;
  const models = await input.store.list({ organizationId: input.organizationId });
  cache.set(key, { models, expiresAt: input.nowMs + MODEL_PRICING_CACHE_TTL_MS });
  return models;
}
