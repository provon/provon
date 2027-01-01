import { Hono, type Context } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import type { Permission } from '@provon/auth/access/permissions';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrixResolver,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import { isResponse, requirePublicApiKey } from '../../auth/request-authorization.js';
import { organizationSessionRoute } from '../../session/organization-session-route.js';
import type { SessionRouteServices } from '../../session/route-options.js';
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
  /** Session plumbing for organization-scoped management routes. */
  sessionServices?: SessionRouteServices;
  providerKeyManager?: GatewayProviderKeyManagementStore;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  fetchImpl?: typeof fetch;
  testConnection?: GatewayConnectionTester;
  discoverModels?: GatewayModelDiscoverer;
  enableDiscoveredModels?: GatewayDiscoveredModelsEnabler;
}

type OrganizationAccess = { organizationId: string };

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

  const publicApiScope: GatewayRouteScope = {
    apiKeyOnly: true,
  };

  /** Organization-scoped session route wrapper (Workbench). */
  function orgRoute(
    permission: Permission,
    handler: (c: Context, access: OrganizationAccess) => Promise<Response>,
  ): (c: Context) => Promise<Response> {
    return (c) => {
      const organizationId = c.req.param('organizationId') ?? '';
      return organizationSessionRoute(c, deps.sessionServices, organizationId, permission, () =>
        handler(c, { organizationId }),
      );
    };
  }

  /** Public API-key route wrapper. */
  async function publicRead(c: Context): Promise<OrganizationAccess | Response> {
    const access = await requireGatewayKeyRead(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    const publicApiKeyError = requirePublicApiKey(access);
    if (publicApiKeyError) return publicApiKeyError;
    return { organizationId: access.organizationId };
  }

  async function publicWrite(c: Context): Promise<OrganizationAccess | Response> {
    const access = await resolveGatewayKeyWriteRequestContext(c, publicApiScope, authResolver);
    if (isResponse(access)) return access;
    return { organizationId: access.organizationId };
  }

  async function readAccess(c: Context): Promise<OrganizationAccess | Response> {
    const access = await requireGatewayKeyRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    return { organizationId: access.organizationId };
  }

  const loadCapabilityMatrix = async (organizationId: string, includeDisabled: boolean) =>
    capabilityMatrixResolver
      ? capabilityMatrixResolver({
          requestContext: { organizationId },
          includeDisabled,
        })
      : buildGatewayCapabilityMatrix({
          ...(providerRegistry ? { manifests: providerRegistry.manifests } : {}),
        });

  const handleGatewayProviderKeyCapabilities = async (c: Context, access: OrganizationAccess) => {
    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    const matrix = await loadCapabilityMatrix(access.organizationId, includeDisabled);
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
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/capabilities',
    orgRoute('organization:read', handleGatewayProviderKeyCapabilities),
  );
  app.get('/v1/gateway/provider-keys/:keyId/capabilities', async (c) => {
    const access = await publicRead(c);
    if (isResponse(access)) return access;
    return handleGatewayProviderKeyCapabilities(c, access);
  });

  const handleGatewayProviderKeys = async (c: Context, access: OrganizationAccess) => {
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    const keys = await manager.list({
      organizationId: access.organizationId,
      provider: optionalQuery(c.req.query('provider')),
      includeDisabled: c.req.query('includeDisabled') !== 'false',
    });
    return c.json({ keys });
  };
  app.get(
    '/v1/organizations/:organizationId/gateway/provider-keys',
    orgRoute('organization:read', handleGatewayProviderKeys),
  );
  app.get('/v1/gateway/provider-keys', async (c) => {
    const access = await publicRead(c);
    if (isResponse(access)) return access;
    return handleGatewayProviderKeys(c, access);
  });

  const handleTestGatewayProvider = async (c: Context) => {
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
        await testConnection!({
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
  const testGatewayProvider = async (c: Context) => {
    if (!testConnection) {
      return jsonErrorResponse(
        501,
        'GATEWAY_CONNECTION_TEST_UNAVAILABLE',
        'Provider connection testing is not available in this deployment.',
      );
    }
    return handleTestGatewayProvider(c);
  };
  const handleTestGatewayProviderScoped = async (
    c: Context,
    _access: OrganizationAccess,
  ): Promise<Response> => testGatewayProvider(c);
  app.post(
    '/v1/organizations/:organizationId/gateway/providers/test-connection',
    orgRoute('organization:update', handleTestGatewayProviderScoped),
  );
  app.post('/v1/gateway/providers/test-connection', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return testGatewayProvider(c);
  });

  const handleDiscoverModels = async (c: Context, access: OrganizationAccess) => {
    if (!discoverModels) {
      return jsonErrorResponse(
        501,
        'GATEWAY_MODEL_DISCOVERY_UNAVAILABLE',
        'Model discovery is not available in this deployment.',
      );
    }
    try {
      const result = await discoverModels({
        organizationId: access.organizationId,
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
  app.post(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/discover-models',
    orgRoute('organization:update', handleDiscoverModels),
  );

  const handleEnableDiscoveredModels = async (c: Context, access: OrganizationAccess) => {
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
        organizationId: access.organizationId,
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
  app.post(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/discover-models/enable',
    orgRoute('organization:update', handleEnableDiscoveredModels),
  );

  const probeProviderHealth = async (c: Context, _access: OrganizationAccess) => {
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
  app.post(
    '/v1/organizations/:organizationId/gateway/providers/health',
    orgRoute('organization:update', probeProviderHealth),
  );
  app.post('/v1/gateway/providers/health', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return probeProviderHealth(c, access);
  });

  const handleCreateGatewayProviderKey = async (c: Context, access: OrganizationAccess) => {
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
        organizationId: access.organizationId,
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
      organizationId: access.organizationId,
      ...input.key,
    });
    if (input.apiKey) {
      try {
        await manager.createCredential({
          organizationId: access.organizationId,
          keyId: key.id,
          apiKey: input.apiKey,
          label: input.key.displayName,
          enabled: true,
          priority: 0,
        });
      } catch (error) {
        await manager
          .deleteKey({
            organizationId: access.organizationId,
            keyId: key.id,
          })
          .catch(() => undefined);
        throw error;
      }
    }
    return c.json(
      {
        key: await readProviderKey(manager, {
          organizationId: access.organizationId,
          keyId: key.id,
        }),
      },
      201,
    );
  };
  app.post(
    '/v1/organizations/:organizationId/gateway/provider-keys',
    orgRoute('organization:update', handleCreateGatewayProviderKey),
  );
  app.post(
    '/v1/organizations/:organizationId/gateway/providers',
    orgRoute('organization:update', handleCreateGatewayProviderKey),
  );
  app.post('/v1/gateway/provider-keys', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleCreateGatewayProviderKey(c, access);
  });
  app.post('/v1/gateway/providers', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleCreateGatewayProviderKey(c, access);
  });

  const handleUpdateGatewayProviderKey = async (c: Context, access: OrganizationAccess) => {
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
      organizationId: access.organizationId,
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
      organizationId: access.organizationId,
      keyId,
      ...withoutUndefinedProvider(input.key),
    });
    if (input.apiKey) {
      const key = await readProviderKey(manager, {
        organizationId: access.organizationId,
        keyId,
      });
      const primary = key.credentials[0];
      if (primary) {
        await manager.updateCredential({
          organizationId: access.organizationId,
          keyId,
          credentialId: primary.id,
          apiKey: input.apiKey,
          label: primary.label ?? key.displayName,
          enabled: true,
          priority: 0,
        });
      } else {
        await manager.createCredential({
          organizationId: access.organizationId,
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
        organizationId: access.organizationId,
        keyId,
      }),
    });
  };
  app.patch(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId',
    orgRoute('organization:update', handleUpdateGatewayProviderKey),
  );
  app.patch(
    '/v1/organizations/:organizationId/gateway/providers/:keyId',
    orgRoute('organization:update', handleUpdateGatewayProviderKey),
  );
  app.patch('/v1/gateway/provider-keys/:keyId', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleUpdateGatewayProviderKey(c, access);
  });
  app.patch('/v1/gateway/providers/:keyId', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleUpdateGatewayProviderKey(c, access);
  });

  const handleDeleteGatewayProviderKey = async (c: Context, access: OrganizationAccess) => {
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    await manager.deleteKey({
      organizationId: access.organizationId,
      keyId: c.req.param('keyId') ?? '',
    });
    return c.json({ ok: true });
  };
  app.delete(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId',
    orgRoute('organization:update', handleDeleteGatewayProviderKey),
  );
  app.delete(
    '/v1/organizations/:organizationId/gateway/providers/:keyId',
    orgRoute('organization:update', handleDeleteGatewayProviderKey),
  );
  app.delete('/v1/gateway/provider-keys/:keyId', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleDeleteGatewayProviderKey(c, access);
  });
  app.delete('/v1/gateway/providers/:keyId', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleDeleteGatewayProviderKey(c, access);
  });

  const handleUpsertCapability = async (c: Context, access: OrganizationAccess) => {
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const input = normalizeCapabilityPayload(payload);
    if (input instanceof Response) return input;
    const binding = await manager.upsertModelBinding({
      organizationId: access.organizationId,
      keyId: c.req.param('keyId') ?? '',
      ...input,
    });
    return c.json({ binding });
  };
  app.post(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/capabilities',
    orgRoute('organization:update', handleUpsertCapability),
  );
  app.post('/v1/gateway/provider-keys/:keyId/capabilities', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleUpsertCapability(c, access);
  });

  const handleDeleteCapability = async (c: Context, access: OrganizationAccess) => {
    const manager = providerKeyManager;
    if (!manager) return gatewayKeysUnavailableResponse();
    await manager.deleteModelBinding({
      organizationId: access.organizationId,
      keyId: c.req.param('keyId') ?? '',
      bindingId: c.req.param('capabilityId') ?? '',
    });
    return c.json({ ok: true });
  };
  app.delete(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/capabilities/:capabilityId',
    orgRoute('organization:update', handleDeleteCapability),
  );
  app.delete('/v1/gateway/provider-keys/:keyId/capabilities/:capabilityId', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleDeleteCapability(c, access);
  });

  const handleSetEnabled = async (c: Context, access: OrganizationAccess) => {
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
      organizationId: access.organizationId,
      keyId: c.req.param('keyId') ?? '',
      enabled: payload.enabled,
    });
    return c.json({
      key: await readProviderKey(manager, {
        organizationId: access.organizationId,
        keyId: c.req.param('keyId') ?? '',
      }),
    });
  };
  app.patch(
    '/v1/organizations/:organizationId/gateway/provider-keys/:keyId/enabled',
    orgRoute('organization:update', handleSetEnabled),
  );
  app.patch('/v1/gateway/provider-keys/:keyId/enabled', async (c) => {
    const access = await publicWrite(c);
    if (isResponse(access)) return access;
    return handleSetEnabled(c, access);
  });

  const handleReorder = async (c: Context, access: OrganizationAccess) => {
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
        organizationId: access.organizationId,
        keyId,
        priority: index,
      });
    }
    return c.json({ ok: true });
  };
  app.post(
    '/v1/organizations/:organizationId/gateway/provider-keys/reorder',
    orgRoute('organization:update', handleReorder),
  );

  // Project-qualified read helpers remain available to machine callers that
  // address the project explicitly; they resolve the project's organization.
  app.get('/v1/projects/:projectId/gateway/provider-keys', async (c) => {
    const access = await readAccess(c);
    if (isResponse(access)) return access;
    return handleGatewayProviderKeys(c, access);
  });
}

function withoutUndefinedProvider<T extends { provider?: string }>(input: T): Omit<T, 'provider'> {
  const { provider: _provider, ...rest } = input;
  return rest;
}
