import { Hono, type Context } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import type { Permission } from '@provon/auth/access/permissions';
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
} from '../../auth/request-authorization.js';
import { organizationSessionRoute } from '../../session/organization-session-route.js';
import type { SessionRouteServices } from '../../session/route-options.js';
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

export interface GatewayCatalogRouteDependencies {
  authResolver: AuthResolver;
  /** Session plumbing for organization-scoped management routes. */
  sessionServices?: SessionRouteServices;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  providerRegistry?: GatewayProviderManifestRegistry;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  providerKeyManager?: GatewayProviderKeyManagementStore;
}

interface CatalogScope {
  organizationId: string;
  projectId?: string;
}

export function mountGatewayCatalogRoutes(app: Hono, deps: GatewayCatalogRouteDependencies): void {
  const { authResolver } = deps;

  function orgRoute(
    permission: Permission,
    handler: (c: Context, scope: CatalogScope) => Promise<Response>,
  ): (c: Context) => Promise<Response> {
    return (c) => {
      const organizationId = c.req.param('organizationId') ?? '';
      return organizationSessionRoute(c, deps.sessionServices, organizationId, permission, () =>
        handler(c, { organizationId }),
      );
    };
  }

  async function publicRead(c: Context): Promise<CatalogScope | Response> {
    const access = await requireGatewayKeyRead(authResolver, c.req.raw);
    if (isResponse(access)) return access;
    const publicApiKeyError = requirePublicApiKey(access);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(access, 'workspace:read');
    if (capabilityError) return capabilityError;
    return {
      organizationId: access.organizationId,
      ...(access.projectId ? { projectId: access.projectId } : {}),
    };
  }

  async function projectRead(c: Context): Promise<CatalogScope | Response> {
    const access = await requireGatewayKeyRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const capabilityError =
      access.actor.type === 'api_key' ? requireApiKeyCapability(access, 'workspace:read') : null;
    if (capabilityError) return capabilityError;
    return {
      organizationId: access.organizationId,
      ...(access.projectId ? { projectId: access.projectId } : {}),
    };
  }

  const loadMatrix = async (scope: CatalogScope, includeDisabled: boolean) =>
    deps.capabilityMatrixResolver
      ? deps.capabilityMatrixResolver({
          requestContext: { organizationId: scope.organizationId },
          includeDisabled,
        })
      : buildGatewayCapabilityMatrix({
          ...(deps.providerRegistry ? { manifests: deps.providerRegistry.manifests } : {}),
        });

  const loadRuntimeSnapshot = async (scope: CatalogScope, c: Context, path: string) =>
    (await deps.projectRuntimeResolver?.({
      requestContext: scope,
      request: c.req.raw,
      path,
    })) ?? null;

  const handleCapabilityMatrix = async (c: Context, scope: CatalogScope) => {
    const includeDisabled = c.req.query('includeDisabled') !== 'false';
    return c.json(await loadMatrix(scope, includeDisabled));
  };
  app.get(
    '/v1/organizations/:organizationId/gateway/capability-matrix',
    orgRoute('organization:read', handleCapabilityMatrix),
  );
  app.get('/v1/projects/:projectId/gateway/capability-matrix', async (c) => {
    const scope = await projectRead(c);
    if (isResponse(scope)) return scope;
    return handleCapabilityMatrix(c, scope);
  });
  app.get('/v1/gateway/capability-matrix', async (c) => {
    const scope = await publicRead(c);
    if (isResponse(scope)) return scope;
    return handleCapabilityMatrix(c, scope);
  });

  const handleGatewayProviders = async (c: Context, scope: CatalogScope) => {
    const catalog = buildGatewayProviderCatalog({ providerRegistry: deps.providerRegistry });
    const targets = deps.providerKeyManager
      ? await deps.providerKeyManager.list({
          organizationId: scope.organizationId,
          includeDisabled: true,
        })
      : ((await loadRuntimeSnapshot(scope, c, '/chat/completions'))?.targets ?? []);
    return c.json(addCustomProvidersToCatalog(catalog, targets));
  };
  app.get(
    '/v1/organizations/:organizationId/gateway/providers',
    orgRoute('organization:read', handleGatewayProviders),
  );
  app.get('/v1/projects/:projectId/gateway/providers', async (c) => {
    const scope = await projectRead(c);
    if (isResponse(scope)) return scope;
    return handleGatewayProviders(c, scope);
  });
  app.get('/v1/gateway/providers', async (c) => {
    const scope = await publicRead(c);
    if (isResponse(scope)) return scope;
    return handleGatewayProviders(c, scope);
  });

  const handleGatewayModelSelection = async (c: Context, scope: CatalogScope) => {
    const endpoint = parseModelSelectionEndpoint(c.req.query('endpoint'));
    if (endpoint instanceof Response) return endpoint;
    const features = parseModelSelectionFeatures(c.req.query('features'));
    if (features instanceof Response) return features;

    const matrix = await loadMatrix(scope, false);
    const runtimeSnapshot = await loadRuntimeSnapshot(
      scope,
      c,
      endpoint ? endpointPath(endpoint) : '/chat/completions',
    );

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
  app.get(
    '/v1/organizations/:organizationId/gateway/model-selection',
    orgRoute('organization:read', handleGatewayModelSelection),
  );
  app.get('/v1/projects/:projectId/gateway/model-selection', async (c) => {
    const scope = await projectRead(c);
    if (isResponse(scope)) return scope;
    return handleGatewayModelSelection(c, scope);
  });
  app.get('/v1/gateway/model-selection', async (c) => {
    const scope = await publicRead(c);
    if (isResponse(scope)) return scope;
    return handleGatewayModelSelection(c, scope);
  });
}
