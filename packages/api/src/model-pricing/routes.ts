import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapability,
  requireProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { badRequestResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import {
  findModelPrice,
  listDefaultModelPrices,
  resolveProjectModelPrices,
} from '@provon/model-pricing/service';
import {
  type ModelPricingStore,
  type ModelPrice,
  type ModelPriceUpsertInput,
  type PricingTierCondition,
  type PricingTierOperator,
  type PricingTier,
} from '@provon/model-pricing/types';

export interface ModelPricingRoutesOptions {
  authResolver?: AuthResolver;
  store?: ModelPricingStore;
}

type ModelPricePayload = Omit<ModelPriceUpsertInput, 'id' | 'organizationId' | 'projectId'>;
type ModelPricingRouteGroup = 'publicApi' | 'workspaceApi';

export function createModelPricingRoutes(opts: ModelPricingRoutesOptions = {}): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const handlers = createModelPricingRouteHandlers({ authResolver, store: opts.store });

  app.get('/v1/model-prices', (c) => handlers.list(c, 'publicApi'));
  app.get('/v1/projects/:projectId/model-prices', (c) => handlers.list(c, 'workspaceApi'));
  app.get('/v1/model-price-matches', (c) => handlers.match(c, 'publicApi'));
  app.get('/v1/projects/:projectId/model-price-matches', (c) => handlers.match(c, 'workspaceApi'));
  app.post('/v1/model-prices', (c) => handlers.upsert(c, 'publicApi'));
  app.post('/v1/projects/:projectId/model-prices', (c) => handlers.upsert(c, 'workspaceApi'));
  app.patch('/v1/model-prices/:modelPriceId', (c) => handlers.update(c, 'publicApi'));
  app.patch('/v1/projects/:projectId/model-prices/:modelPriceId', (c) =>
    handlers.update(c, 'workspaceApi'),
  );
  app.delete('/v1/model-prices/:modelPriceId/override', (c) => handlers.reset(c, 'publicApi'));
  app.delete('/v1/projects/:projectId/model-prices/:modelPriceId/override', (c) =>
    handlers.reset(c, 'workspaceApi'),
  );
  app.delete('/v1/model-prices/:modelPriceId', (c) => handlers.delete(c, 'publicApi'));
  app.delete('/v1/projects/:projectId/model-prices/:modelPriceId', (c) =>
    handlers.delete(c, 'workspaceApi'),
  );

  return app;
}

function createModelPricingRouteHandlers(input: {
  authResolver: AuthResolver;
  store?: ModelPricingStore;
}) {
  const { authResolver, store } = input;
  return {
    list: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingRead(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      const models = await listResolvedModels(store, requestContext);
      return c.json({ models });
    },
    match: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingRead(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      const model = c.req.query('model')?.trim();
      if (!model) return badRequestResponse('model is required');
      const models = await listResolvedModels(store, requestContext);
      const match = findModelPrice(model, {
        providerId: c.req.query('providerId')?.trim() || null,
        models,
      });
      return c.json({ match });
    },
    upsert: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingWrite(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      if (!store) return modelPricingUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (isResponse(payload)) return payload;
      const input = modelPricePayload(payload);
      if (isResponse(input)) return input;
      const model = await store.upsert({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        ...input,
      });
      return c.json({ model }, 201);
    },
    update: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingWrite(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      if (!store) return modelPricingUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (isResponse(payload)) return payload;
      const input = modelPricePayload(payload);
      if (isResponse(input)) return input;
      const model = await store.upsert({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        id: routeParam(c, 'modelPriceId'),
        ...input,
      });
      return c.json({ model });
    },
    reset: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingWrite(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      if (!store) return modelPricingUnavailableResponse();
      await store.reset({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        id: routeParam(c, 'modelPriceId'),
      });
      return c.json({ ok: true });
    },
    delete: async (c: Context, routeGroup: ModelPricingRouteGroup) => {
      const requestContext = await resolveModelPricingWrite(authResolver, c, routeGroup);
      if (isResponse(requestContext)) return requestContext;
      if (!store) return modelPricingUnavailableResponse();
      await store.delete({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        id: routeParam(c, 'modelPriceId'),
      });
      return c.json({ ok: true });
    },
  };
}

async function listResolvedModels(
  store: ModelPricingStore | undefined,
  requestContext: Pick<RequestContext, 'organizationId' | 'projectId'>,
): Promise<readonly ModelPrice[]> {
  const projectModels = store
    ? await store.list({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
      })
    : [];
  return resolveProjectModelPrices(projectModels, { defaults: listDefaultModelPrices() });
}

async function resolveModelPricingRead(
  authResolver: AuthResolver,
  c: Context,
  routeGroup: ModelPricingRouteGroup,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(
    authResolver,
    c.req.raw,
    routeGroup === 'workspaceApi' ? c.req.param('projectId') : undefined,
  );
  if (isResponse(requestContext)) return requestContext;
  if (routeGroup === 'publicApi') {
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
  }
  return requireApiKeyCapability(requestContext, 'model-pricing:read') ?? requestContext;
}

async function resolveModelPricingWrite(
  authResolver: AuthResolver,
  c: Context,
  routeGroup: ModelPricingRouteGroup,
): Promise<RequestContext | Response> {
  const requestContext = await requireModelPricingWrite(
    authResolver,
    c.req.raw,
    routeGroup === 'workspaceApi' ? c.req.param('projectId') : undefined,
  );
  if (isResponse(requestContext)) return requestContext;
  if (routeGroup === 'publicApi') {
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
  }
  return requestContext;
}

async function requireModelPricingWrite(
  authResolver: AuthResolver,
  request: Request,
  projectId?: string,
) {
  const requestContext = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, 'model-pricing:write') ?? requestContext;
  }
  return requireProjectPermission(requestContext, 'project:update') ?? requestContext;
}

function modelPricePayload(value: Record<string, unknown>): ModelPricePayload | Response {
  const providerId = stringField(value, 'providerId');
  const modelId = stringField(value, 'modelId');
  const baseModelPriceId = stringField(value, 'baseModelPriceId');
  if (!modelId) return badRequestResponse('modelId is required');
  if (modelId.includes('/'))
    return badRequestResponse('modelId must not include a provider prefix');
  if (providerId?.includes('/')) return badRequestResponse('providerId must not contain "/"');
  if (!baseModelPriceId && !providerId) {
    return badRequestResponse('providerId is required for custom model pricing');
  }
  const pricingTiers = pricingTiersField(value.pricingTiers);
  if (isResponse(pricingTiers)) return pricingTiers;
  return {
    providerId,
    modelId,
    pricingTiers,
    baseModelPriceId,
  };
}

function pricingTiersField(value: unknown): PricingTier[] | Response {
  if (!Array.isArray(value) || value.length === 0)
    return badRequestResponse('pricingTiers is required');
  const tiers: PricingTier[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return badRequestResponse('pricingTiers must contain objects');
    }
    const tier = raw as Record<string, unknown>;
    const prices = objectField(tier.prices);
    const conditions = pricingTierConditionsField(tier.conditions);
    if (!prices) return badRequestResponse('tier prices are required');
    if (isResponse(conditions)) return conditions;
    tiers.push({
      id: stringField(tier, 'id') ?? '',
      name: stringField(tier, 'name') ?? 'Standard',
      isDefault: booleanField(tier.isDefault),
      priority: numberField(tier.priority) ?? 0,
      conditions,
      prices: Object.fromEntries(
        Object.entries(prices).flatMap(([key, price]) => {
          const parsed = typeof price === 'number' ? price : Number(price);
          return Number.isFinite(parsed) && parsed >= 0 ? [[key, parsed]] : [];
        }),
      ),
    });
  }
  return tiers;
}

const PRICING_TIER_OPERATORS = new Set<PricingTierOperator>([
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'neq',
]);

function pricingTierConditionsField(value: unknown): PricingTierCondition[] | Response {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return badRequestResponse('tier conditions must be an array');
  const conditions: PricingTierCondition[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return badRequestResponse('tier conditions must contain objects');
    }
    const condition = raw as Record<string, unknown>;
    const usageDetailPattern = stringField(condition, 'usageDetailPattern');
    const operator = pricingTierOperatorField(condition.operator);
    const numericValue = numberField(condition.value);
    if (!usageDetailPattern)
      return badRequestResponse('tier condition usageDetailPattern is required');
    if (!operator) return badRequestResponse('tier condition operator is invalid');
    if (numericValue === null) return badRequestResponse('tier condition value must be a number');
    conditions.push({
      usageDetailPattern,
      operator,
      value: numericValue,
      ...(typeof condition.caseSensitive === 'boolean'
        ? { caseSensitive: condition.caseSensitive }
        : {}),
    });
  }
  return conditions;
}

function pricingTierOperatorField(value: unknown): PricingTierOperator | null {
  return typeof value === 'string' && PRICING_TIER_OPERATORS.has(value as PricingTierOperator)
    ? (value as PricingTierOperator)
    : null;
}

function stringField(value: Record<string, unknown>, key: string): string | null {
  const raw = value[key];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function objectField(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numberField(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function booleanField(value: unknown): boolean {
  return value === true || value === 'true';
}

function routeParam(c: Context, name: string): string {
  return c.req.param(name) ?? '';
}

function modelPricingUnavailableResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'MODEL_PRICING_STORE_UNAVAILABLE',
        message: 'Model pricing management is not configured for this runtime.',
      },
    }),
    { status: 501, headers: { 'content-type': 'application/json' } },
  );
}
