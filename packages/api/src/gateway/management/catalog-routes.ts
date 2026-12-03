import { Hono, type Context } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrixResolver,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import type { GatewayProjectRuntimeResolver } from '@provon/gateway/routing/types';
import {
  isResponse,
  requireApiKeyCapability,
  requirePublicApiKey,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import {
  addCustomProvidersToCatalog,
  buildGatewayModelSelectionManifest,
  buildGatewayProviderCatalog,
} from '../catalog/index.js';
import {
  endpointPath,
  parseModelSelectionEndpoint,
  parseModelSelectionFeatures,
} from './model-selection.js';
import { requireGatewayKeyRead } from './access.js';
import { projectGatewaySystemTopology } from './system-topology.js';

export interface GatewayCatalogRouteDependencies {
  authResolver: AuthResolver;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  providerRegistry?: GatewayProviderManifestRegistry;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  providerKeyManager?: GatewayProviderKeyManagementStore;
}

export function mountGatewayCatalogRoutes(app: Hono, deps: GatewayCatalogRouteDependencies): void {
  const { authResolver } = deps;

  app.get('/v1/projects/:projectId/gateway/system-topology', async (c) => {
    const requestContext = await requireGatewayKeyRead(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    if (!deps.projectRuntimeResolver || !deps.capabilityMatrixResolver) {
      return c.json(
        {
          error: {
            code: 'GATEWAY_TOPOLOGY_UNAVAILABLE',
            message: 'Gateway topology is unavailable.',
          },
        },
        501,
      );
    }
    const snapshot = await deps.projectRuntimeResolver({
      requestContext,
      path: '/gateway/system-topology',
      request: c.req.raw,
    });
    const matrix = await deps.capabilityMatrixResolver({ requestContext, includeDisabled: true });
    const catalog = buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry });
    return c.json(projectGatewaySystemTopology(snapshot, matrix, catalog));
  });

  const handleCapabilityMatrix = async (c: Context) => {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    const matrix = deps.capabilityMatrixResolver
      ? await deps.capabilityMatrixResolver({ requestContext, includeDisabled })
      : buildGatewayCapabilityMatrix({
          ...(deps.providerRegistry ? { manifests: deps.providerRegistry.manifests } : {}),
        });
    return c.json(matrix);
  };
  const handlePublicCapabilityMatrix = async (c: Context) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    const matrix = deps.capabilityMatrixResolver
      ? await deps.capabilityMatrixResolver({ requestContext, includeDisabled })
      : buildGatewayCapabilityMatrix({
          ...(deps.providerRegistry ? { manifests: deps.providerRegistry.manifests } : {}),
        });
    return c.json(matrix);
  };
  app.get('/v1/projects/:projectId/gateway/capability-matrix', handleCapabilityMatrix);
  app.get('/v1/gateway/capability-matrix', handlePublicCapabilityMatrix);

  const handleGatewayProviders = async (c: Context) => {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const catalog = buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry });
    const targets = deps.providerKeyManager
      ? await deps.providerKeyManager.list({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          includeDisabled: true,
        })
      : ((
          await deps.projectRuntimeResolver?.({
            requestContext,
            request: c.req.raw,
            path: '/chat/completions',
          })
        )?.targets ?? []);
    return c.json(addCustomProvidersToCatalog(catalog, targets));
  };
  const handlePublicGatewayProviders = async (c: Context) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const catalog = buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry });
    const targets = deps.providerKeyManager
      ? await deps.providerKeyManager.list({
          organizationId: requestContext.organizationId,
          projectId: requestContext.projectId,
          includeDisabled: true,
        })
      : ((
          await deps.projectRuntimeResolver?.({
            requestContext,
            request: c.req.raw,
            path: '/chat/completions',
          })
        )?.targets ?? []);
    return c.json(addCustomProvidersToCatalog(catalog, targets));
  };
  app.get('/v1/projects/:projectId/gateway/providers', handleGatewayProviders);
  app.get('/v1/gateway/providers', handlePublicGatewayProviders);

  const handleGatewayModelSelection = async (c: Context) => {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const endpoint = parseModelSelectionEndpoint(c.req.query('endpoint'));
    if (endpoint instanceof Response) return endpoint;
    const features = parseModelSelectionFeatures(c.req.query('features'));
    if (features instanceof Response) return features;

    const matrix = deps.capabilityMatrixResolver
      ? await deps.capabilityMatrixResolver({ requestContext, includeDisabled: false })
      : buildGatewayCapabilityMatrix({
          ...(deps.providerRegistry ? { manifests: deps.providerRegistry.manifests } : {}),
        });
    const runtimeSnapshot =
      (await deps.projectRuntimeResolver?.({
        requestContext,
        request: c.req.raw,
        path: endpoint ? endpointPath(endpoint) : '/chat/completions',
      })) ?? null;

    return c.json(
      buildGatewayModelSelectionManifest({
        catalog: addCustomProvidersToCatalog(
          buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry }),
          runtimeSnapshot?.targets ?? [],
        ),
        matrix,
        runtimeSnapshot,
        endpoint,
        features,
      }),
    );
  };
  const handlePublicGatewayModelSelection = async (c: Context) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const endpoint = parseModelSelectionEndpoint(c.req.query('endpoint'));
    if (endpoint instanceof Response) return endpoint;
    const features = parseModelSelectionFeatures(c.req.query('features'));
    if (features instanceof Response) return features;

    const matrix = deps.capabilityMatrixResolver
      ? await deps.capabilityMatrixResolver({ requestContext, includeDisabled: false })
      : buildGatewayCapabilityMatrix({
          ...(deps.providerRegistry ? { manifests: deps.providerRegistry.manifests } : {}),
        });
    const runtimeSnapshot =
      (await deps.projectRuntimeResolver?.({
        requestContext,
        request: c.req.raw,
        path: endpoint ? endpointPath(endpoint) : '/chat/completions',
      })) ?? null;

    return c.json(
      buildGatewayModelSelectionManifest({
        catalog: addCustomProvidersToCatalog(
          buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry }),
          runtimeSnapshot?.targets ?? [],
        ),
        matrix,
        runtimeSnapshot,
        endpoint,
        features,
      }),
    );
  };
  app.get('/v1/projects/:projectId/gateway/model-selection', handleGatewayModelSelection);
  app.get('/v1/gateway/model-selection', handlePublicGatewayModelSelection);
}
