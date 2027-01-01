import { Hono } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { SessionRouteServices } from '../../session/route-options.js';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayCapabilityMatrixResolver } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import type { GatewayProjectRuntimeResolver } from '@provon/gateway/routing/types';
import {
  mountGatewayCatalogRoutes,
  type GatewayCatalogRouteDependencies,
} from './catalog-routes.js';
import {
  mountGatewayProviderKeyRoutes,
  type GatewayConnectionTester,
  type GatewayDiscoveredModelsEnabler,
  type GatewayModelDiscoverer,
  type GatewayProviderKeyRouteDependencies,
} from './provider-key-routes.js';

export interface GatewayManagementRoutesOptions {
  authResolver?: AuthResolver;
  /** Session plumbing for organization-scoped Workbench routes. */
  sessionServices?: SessionRouteServices;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  providerKeyManager?: GatewayProviderKeyManagementStore;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
  fetchImpl?: typeof fetch;
  testConnection?: GatewayConnectionTester;
  discoverModels?: GatewayModelDiscoverer;
  enableDiscoveredModels?: GatewayDiscoveredModelsEnabler;
}

export function createGatewayManagementRoutes(opts: GatewayManagementRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();

  const catalogDeps: GatewayCatalogRouteDependencies = {
    authResolver,
    sessionServices: opts.sessionServices,
    capabilityMatrixResolver: opts.capabilityMatrixResolver,
    providerRegistry: opts.providerRegistry,
    projectRuntimeResolver: opts.projectRuntimeResolver,
    providerKeyManager: opts.providerKeyManager,
  };
  const providerKeyDeps: GatewayProviderKeyRouteDependencies = {
    authResolver,
    sessionServices: opts.sessionServices,
    providerKeyManager: opts.providerKeyManager,
    baseUrlPolicy: opts.baseUrlPolicy,
    providerRegistry: opts.providerRegistry,
    capabilityMatrixResolver: opts.capabilityMatrixResolver,
    fetchImpl: opts.fetchImpl,
    ...(opts.testConnection ? { testConnection: opts.testConnection } : {}),
    ...(opts.discoverModels ? { discoverModels: opts.discoverModels } : {}),
    ...(opts.enableDiscoveredModels ? { enableDiscoveredModels: opts.enableDiscoveredModels } : {}),
  };

  mountGatewayCatalogRoutes(app, catalogDeps);
  mountGatewayProviderKeyRoutes(app, providerKeyDeps);

  return app;
}
