import { resolveProjectModelPrices } from '@provon/model-pricing/service';
import type {
  ModelPrice,
  ModelPricingStore,
  ProjectModelPriceRecord,
} from '@provon/model-pricing/types';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { GATEWAY_PLUGIN_STATE, requireGatewayRequestContext, stateValue } from './state.js';

const MODEL_PRICING_CACHE_TTL_MS = 30_000;
const modelPricingCaches = new WeakMap<
  ModelPricingStore,
  Map<string, { expiresAt: number; models: readonly ProjectModelPriceRecord[] }>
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
  const projectModels = await cachedProjectModelPrices({
    store: input.opts.modelPricingStore,
    organizationId: requestContext.organizationId,
    projectId: requestContext.projectId,
    nowMs: ctx.startedAtMs,
  });
  const models = projectModels.length > 0 ? resolveProjectModelPrices(projectModels) : undefined;
  ctx.state.set(GATEWAY_PLUGIN_STATE.modelPricing, models ?? null);
  return models;
}

async function cachedProjectModelPrices(input: {
  store?: ModelPricingStore;
  organizationId: string;
  projectId: string;
  nowMs: number;
}): Promise<readonly ProjectModelPriceRecord[]> {
  if (!input.store) return [];
  let cache = modelPricingCaches.get(input.store);
  if (!cache) {
    cache = new Map();
    modelPricingCaches.set(input.store, cache);
  }
  const key = `${input.organizationId}\0${input.projectId}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > input.nowMs) return cached.models;
  const models = await input.store.list({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  cache.set(key, { models, expiresAt: input.nowMs + MODEL_PRICING_CACHE_TTL_MS });
  return models;
}
