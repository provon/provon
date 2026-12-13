import { Hono, type Context } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrixResolver,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import { isResponse, requirePublicApiKey } from '../../auth/request-authorization.js';
import {
  GatewayRouteScope,
  gatewayKeysUnavailableResponse,
  requireGatewayKeyRead,
  resolveGatewayKeyWriteRequestContext,
} from './access.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import {
  normalizeCapabilityPayload,
  normalizeCreateKeyPayload,
  normalizeUpdateKeyPayload,
  readProviderKey,
  validateKeyBaseUrl,
  validateKeyEndpointConfig,
} from './provider-key-payload.js';
import { optionalQuery, readJsonObject, stringArrayField } from './fields.js';
import { requiredStringValue } from './fields.js';
import type {
  GatewayProviderConnectionTestResult,
  TestGatewayProviderConnectionInput,
} from './provider-connection-test.js';
import { probeDecisionServerHealth } from './provider-health.js';
import type {
  EnableDiscoveredModelsInput,
  EnableDiscoveredModelsResult,
  DiscoverStoredModelsInput,
} from './provider-model-discovery.js';
import { ProviderModelDiscoveryError } from './provider-model-discovery.js';

export type GatewayConnectionTester = (
  input: TestGatewayProviderConnectionInput,
) => Promise<GatewayProviderConnectionTestResult>;

export type GatewayModelDiscoverer = (input: DiscoverStoredModelsInput) => Promise<{
  ok: boolean;
  models: { id: string; label?: string }[];
  error: string | null;
  errorCategory: string | null;
  status?: number | null;
}>;

export type GatewayDiscoveredModelsEnabler = (
  input: EnableDiscoveredModelsInput,
) => Promise<EnableDiscoveredModelsResult>;

export interface GatewayProviderKeyRouteDependencies {
  authResolver: AuthResolver;
  providerKeyManager?: GatewayProviderKeyManagementStore;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  fetchImpl?: typeof fetch;
  testConnection?: GatewayConnectionTester;
  discoverModels?: GatewayModelDiscoverer;
  enableDiscoveredModels?: GatewayDiscoveredModelsEnabler;
}

export function mountGatewayProviderKeyRoutes(
  app: Hono,
  deps: GatewayProviderKeyRouteDependencies,
): void {
  const {
    authResolver,
    providerKeyManager,
    baseUrlPolicy,
    providerRegistry,
    capabilityMatrixResolver,
    fetchImpl,
    testConnection,
    discoverModels,
    enableDiscoveredModels,
  } = deps;

  const projectRouteScope: GatewayRouteScope = {
    requestedProjectId: (c: Context) => c.req.param('projectId') ?? undefined,
  };
  const publicApiScope: GatewayRouteScope = {
    apiKeyOnly: true,
  };

  const handleGatewayProviderKeyCapabilities = async (c: Context) => {
    const requestContext = await requireGatewayKeyRead(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;

    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    const matrix = capabilityMatrixResolver
      ? await capabilityMatrixResolver({ requestContext, includeDisabled })
      : buildGatewayCapabilityMatrix({
          ...(providerRegistry ? { manifests: providerRegistry.manifests } : {}),
        });
    const key = matrix.keys.find((entry) => entry.id === c.req.param('keyId'));
    if (!key) {
      return jsonErrorResponse(
        404,
        'GATEWAY_PROVIDER_KEY_NOT_FOUND',
        'Gateway Provider Key was not found.',
      );
    }
    return c.json({ key });
  };
  const handlePublicGatewayProviderKeyCapabilities = async (c: Context) => {
    const requestContext = await requireGatewayKeyRead(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;

    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    const matrix = capabilityMatrixResolver
      ? await capabilityMatrixResolver({ requestContext, includeDisabled })
      : buildGatewayCapabilityMatrix({
          ...(providerRegistry ? { manifests: providerRegistry.manifests } : {}),
        });
    const key = matrix.keys.find((entry) => entry.id === c.req.param('keyId'));
    if (!key) {
      return jsonErrorResponse(
        404,
        'GATEWAY_PROVIDER_KEY_NOT_FOUND',
        'Gateway Provider Key was not found.',
      );
    }
    return c.json({ key });
  };
  app.get(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/capabilities',
    handleGatewayProviderKeyCapabilities,
  );
  app.get(
    '/v1/gateway/provider-keys/:keyId/capabilities',
    handlePublicGatewayProviderKeyCapabilities,
  );

  const handleGatewayProviderKeys = async (c: Context) => {
    const requestContext = await requireGatewayKeyRead(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    const keys = await manager.list({
      organizationId: requestContext.organizationId,
      projectId: requestContext.projectId,
      provider: optionalQuery(c.req.query('provider')),
      includeDisabled: c.req.query('includeDisabled') !== 'false',
    });
    return c.json({ keys });
  };
  const handlePublicGatewayProviderKeys = async (c: Context) => {
    const requestContext = await requireGatewayKeyRead(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    const keys = await manager.list({
      organizationId: requestContext.organizationId,
      projectId: requestContext.projectId,
      provider: optionalQuery(c.req.query('provider')),
      includeDisabled: c.req.query('includeDisabled') !== 'false',
    });
    return c.json({ keys });
  };
  app.get('/v1/projects/:projectId/gateway/provider-keys', handleGatewayProviderKeys);
  app.get('/v1/gateway/provider-keys', handlePublicGatewayProviderKeys);

  app.post(
    '/v1/projects/:projectId/gateway/provider-keys',
    createGatewayProviderKey(projectRouteScope),
  );
  app.post('/v1/gateway/provider-keys', createGatewayProviderKey(publicApiScope));
  app.post(
    '/v1/projects/:projectId/gateway/providers',
    createGatewayProviderKey(projectRouteScope),
  );
  app.post('/v1/gateway/providers', createGatewayProviderKey(publicApiScope));
  app.post(
    '/v1/projects/:projectId/gateway/providers/test-connection',
    testGatewayProvider(projectRouteScope),
  );
  app.post('/v1/gateway/providers/test-connection', testGatewayProvider(publicApiScope));

  app.post(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/discover-models',
    discoverGatewayProviderModels(),
  );
  app.post(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/discover-models/enable',
    enableGatewayDiscoveredModels(),
  );
  app.post(
    '/v1/projects/:projectId/gateway/providers/health',
    probeProviderHealth(projectRouteScope),
  );
  app.post('/v1/gateway/providers/health', probeProviderHealth(publicApiScope));
  app.patch(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId',
    updateGatewayProviderKey(projectRouteScope),
  );
  app.patch('/v1/gateway/provider-keys/:keyId', updateGatewayProviderKey(publicApiScope));
  app.patch(
    '/v1/projects/:projectId/gateway/providers/:keyId',
    updateGatewayProviderKey(projectRouteScope),
  );
  app.patch('/v1/gateway/providers/:keyId', updateGatewayProviderKey(publicApiScope));
  app.delete(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId',
    deleteGatewayProviderKey(projectRouteScope),
  );
  app.delete('/v1/gateway/provider-keys/:keyId', deleteGatewayProviderKey(publicApiScope));
  app.delete(
    '/v1/projects/:projectId/gateway/providers/:keyId',
    deleteGatewayProviderKey(projectRouteScope),
  );
  app.delete('/v1/gateway/providers/:keyId', deleteGatewayProviderKey(publicApiScope));
  app.post(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/capabilities',
    upsertGatewayProviderKeyCapability(projectRouteScope),
  );

  function testGatewayProvider(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      if (!testConnection) {
        return jsonErrorResponse(
          501,
          'GATEWAY_CONNECTION_TEST_UNAVAILABLE',
          'Provider connection testing is not available in this deployment.',
        );
      }
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const input = normalizeCreateKeyPayload(payload, providerRegistry);
      if (input instanceof Response) return input;
      if (input.key.providerKind !== 'custom' || !input.key.endpointConfig) {
        return jsonErrorResponse(
          400,
          'GATEWAY_CUSTOM_PROVIDER_REQUIRED',
          'Connection tests require a custom provider endpoint configuration.',
        );
      }
      const model = requiredStringValue(payload.model, 'model');
      if (model instanceof Response) return model;
      if (input.key.authScheme?.kind !== 'none' && !input.apiKey) {
        return jsonErrorResponse(
          400,
          'GATEWAY_PROVIDER_CREDENTIAL_REQUIRED',
          'An API key is required for this authentication scheme.',
        );
      }
      const endpointError = await validateKeyEndpointConfig(
        input.key.driverId,
        input.key.endpointConfig,
        baseUrlPolicy,
        providerRegistry,
      );
      if (endpointError) return endpointError;
      try {
        return c.json(
          await testConnection({
            providerId: input.key.provider,
            driverId: input.key.driverId ?? 'openai-compatible',
            endpointConfig: input.key.endpointConfig,
            authScheme: input.key.authScheme ?? { kind: 'bearer' },
            apiKey: input.apiKey,
            model,
            fetchImpl: deps.fetchImpl,
            providerRegistry,
            baseUrlPolicy,
          }),
        );
      } catch (error) {
        return c.json({
          ok: false,
          status: 0,
          endpoint: null,
          durationMs: 0,
          error: error instanceof Error ? error.message : 'Connection test failed.',
          errorCategory: null,
        });
      }
    };
  }

  function discoverGatewayProviderModels() {
    return async (c: Context) => {
      const requestContext = await requireGatewayKeyRead(
        authResolver,
        c.req.raw,
        c.req.param('projectId'),
      );
      if (isResponse(requestContext)) return requestContext;
      if (!discoverModels) {
        return jsonErrorResponse(
          501,
          'GATEWAY_MODEL_DISCOVERY_UNAVAILABLE',
          'Model discovery is not available in this deployment.',
        );
      }
      try {
        const result = await discoverModels({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId: c.req.param('keyId') ?? '',
        });
        return c.json(result);
      } catch (error) {
        if (error instanceof ProviderModelDiscoveryError) {
          return jsonErrorResponse(error.httpStatus, error.code, error.message);
        }
        return jsonErrorResponse(
          500,
          'GATEWAY_MODEL_DISCOVERY_FAILED',
          error instanceof Error ? error.message : 'Model discovery failed.',
        );
      }
    };
  }

  function enableGatewayDiscoveredModels() {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(
        c,
        projectRouteScope,
        authResolver,
      );
      if (isResponse(requestContext)) return requestContext;
      if (!enableDiscoveredModels) {
        return jsonErrorResponse(
          501,
          'GATEWAY_MODEL_DISCOVERY_UNAVAILABLE',
          'Model discovery is not available in this deployment.',
        );
      }
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const rawModels = Array.isArray(payload.models) ? payload.models : [];
      const models = rawModels
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean);
      const family = payload.family === 'decision' ? 'decision' : 'chat';
      if (models.length === 0) {
        return jsonErrorResponse(
          400,
          'GATEWAY_MODEL_DISCOVERY_EMPTY',
          'At least one model id is required.',
        );
      }
      try {
        const result = await enableDiscoveredModels({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId: c.req.param('keyId') ?? '',
          models,
          family,
        });
        return c.json(result);
      } catch (error) {
        if (error instanceof ProviderModelDiscoveryError) {
          return jsonErrorResponse(error.httpStatus, error.code, error.message);
        }
        return jsonErrorResponse(
          500,
          'GATEWAY_MODEL_DISCOVERY_FAILED',
          error instanceof Error ? error.message : 'Could not enable discovered models.',
        );
      }
    };
  }

  function probeProviderHealth(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const provider = requiredStringValue(payload.provider, 'provider');
      if (provider instanceof Response) return provider;
      const baseUrl = requiredStringValue(payload.baseUrl, 'baseUrl');
      if (baseUrl instanceof Response) return baseUrl;
      try {
        const result = await probeDecisionServerHealth({
          providerId: provider,
          baseUrl,
          ...(fetchImpl ? { fetchImpl } : {}),
          ...(baseUrlPolicy ? { baseUrlPolicy } : {}),
        });
        return c.json(result);
      } catch (error) {
        return c.json({
          ok: false,
          status: 0,
          url: null,
          durationMs: 0,
          health: null,
          error: error instanceof Error ? error.message : 'Health probe failed.',
          errorCategory: null,
        });
      }
    };
  }

  app.post(
    '/v1/gateway/provider-keys/:keyId/capabilities',
    upsertGatewayProviderKeyCapability(publicApiScope),
  );
  app.delete(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/capabilities/:capabilityId',
    deleteGatewayProviderKeyCapability(projectRouteScope),
  );
  app.delete(
    '/v1/gateway/provider-keys/:keyId/capabilities/:capabilityId',
    deleteGatewayProviderKeyCapability(publicApiScope),
  );
  app.patch(
    '/v1/projects/:projectId/gateway/provider-keys/:keyId/enabled',
    setGatewayProviderKeyEnabled(projectRouteScope),
  );
  app.patch(
    '/v1/gateway/provider-keys/:keyId/enabled',
    setGatewayProviderKeyEnabled(publicApiScope),
  );
  app.post(
    '/v1/projects/:projectId/gateway/provider-keys/reorder',
    reorderGatewayProviderKeys(projectRouteScope),
  );

  function createGatewayProviderKey(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const input = normalizeCreateKeyPayload(payload, providerRegistry);
      if (input instanceof Response) return input;
      const baseUrlError = await validateKeyBaseUrl(
        input.provider,
        input.baseUrl,
        baseUrlPolicy,
        providerRegistry,
        { requireWhenMissing: true },
      );
      if (baseUrlError) return baseUrlError;
      const endpointError = await validateKeyEndpointConfig(
        input.key.driverId,
        input.key.endpointConfig,
        baseUrlPolicy,
        providerRegistry,
      );
      if (endpointError) return endpointError;
      if (input.key.providerKind === 'custom') {
        const existing = await manager.list({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          provider: input.key.provider,
          includeDisabled: true,
        });
        if (existing.length > 0) {
          return jsonErrorResponse(
            409,
            'GATEWAY_PROVIDER_ID_CONFLICT',
            `Gateway provider id "${input.key.provider}" already exists.`,
          );
        }
      }
      const key = await manager.createKey({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        ...input.key,
      });
      if (input.apiKey) {
        try {
          await manager.createCredential({
            organizationId: requestContext.organizationId,
            projectId: requestContext.projectId,
            keyId: key.id,
            apiKey: input.apiKey,
            label: input.key.displayName,
            enabled: true,
            priority: 0,
          });
        } catch (error) {
          await manager
            .deleteKey({
              organizationId: requestContext.organizationId,
              projectId: requestContext.projectId,
              keyId: key.id,
            })
            .catch(() => undefined);
          throw error;
        }
      }
      return c.json(
        {
          key: await readProviderKey(manager, {
            organizationId: requestContext.organizationId,
            projectId: requestContext.projectId,
            keyId: key.id,
          }),
        },
        201,
      );
    };
  }

  function updateGatewayProviderKey(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const input = normalizeUpdateKeyPayload(payload, providerRegistry);
      if (input instanceof Response) return input;
      const baseUrlError = await validateKeyBaseUrl(
        input.key.provider,
        input.key.baseUrl,
        baseUrlPolicy,
        providerRegistry,
        { requireWhenMissing: input.key.baseUrl !== undefined },
      );
      if (baseUrlError) return baseUrlError;
      const existing = await readProviderKey(manager, {
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId: c.req.param('keyId') ?? '',
      });
      const endpointError = await validateKeyEndpointConfig(
        existing.driverId,
        input.key.endpointConfig,
        baseUrlPolicy,
        providerRegistry,
      );
      if (endpointError) return endpointError;
      const keyId = c.req.param('keyId') ?? '';
      await manager.updateKey({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId,
        ...withoutUndefinedProvider(input.key),
      });
      if (input.apiKey) {
        const key = await readProviderKey(manager, {
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId,
        });
        const primary = key.credentials[0];
        if (primary) {
          await manager.updateCredential({
            organizationId: requestContext.organizationId,
            projectId: requestContext.projectId,
            keyId,
            credentialId: primary.id,
            apiKey: input.apiKey,
            label: primary.label ?? key.displayName,
            enabled: true,
            priority: 0,
          });
        } else {
          await manager.createCredential({
            organizationId: requestContext.organizationId,
            projectId: requestContext.projectId,
            keyId,
            apiKey: input.apiKey,
            label: key.displayName,
            enabled: true,
            priority: 0,
          });
        }
      }
      return c.json({
        key: await readProviderKey(manager, {
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId,
        }),
      });
    };
  }

  function deleteGatewayProviderKey(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      await manager.deleteKey({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId: c.req.param('keyId') ?? '',
      });
      return c.json({ ok: true });
    };
  }

  function upsertGatewayProviderKeyCapability(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const input = normalizeCapabilityPayload(payload);
      if (input instanceof Response) return input;
      const binding = await manager.upsertModelBinding({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId: c.req.param('keyId') ?? '',
        ...input,
      });
      return c.json({ binding });
    };
  }

  function deleteGatewayProviderKeyCapability(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      await manager.deleteModelBinding({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId: c.req.param('keyId') ?? '',
        bindingId: c.req.param('capabilityId') ?? '',
      });
      return c.json({ ok: true });
    };
  }

  function setGatewayProviderKeyEnabled(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      if (typeof payload.enabled !== 'boolean') {
        return jsonErrorResponse(
          400,
          'GATEWAY_PROVIDER_KEY_ENABLED_REQUIRED',
          'enabled must be a boolean.',
        );
      }
      await manager.updateKey({
        organizationId: requestContext.organizationId,
        projectId: requestContext.projectId,
        keyId: c.req.param('keyId') ?? '',
        enabled: payload.enabled,
      });
      return c.json({
        key: await readProviderKey(manager, {
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId: c.req.param('keyId') ?? '',
        }),
      });
    };
  }

  function reorderGatewayProviderKeys(scope: GatewayRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveGatewayKeyWriteRequestContext(c, scope, authResolver);
      if (isResponse(requestContext)) return requestContext;
      const manager = providerKeyManager;
      if (!manager) return gatewayKeysUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const orderedKeyIds = stringArrayField(payload.orderedKeyIds);
      if (orderedKeyIds.length === 0) {
        return jsonErrorResponse(400, 'ORDERED_KEY_IDS_REQUIRED', 'orderedKeyIds is required.');
      }
      // Sequential on purpose: libSQL writes through one connection, and
      // concurrent read-modify-write updates can observe a transiently missing
      // row. Reordering a handful of keys does not need parallelism.
      for (const [index, keyId] of orderedKeyIds.entries()) {
        await manager.updateKey({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          keyId,
          priority: index,
        });
      }
      return c.json({ ok: true });
    };
  }
}

function withoutUndefinedProvider<T extends { provider?: string }>(input: T): Omit<T, 'provider'> {
  const { provider: _provider, ...rest } = input;
  return rest;
}
