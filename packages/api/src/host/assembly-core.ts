import type { AuthResolver } from '@provon/auth/resolver';
import type { ApiDeploymentFactory, ApiRouteModules } from '../deployments/route-modules.js';
import {
  pendingSessionCookieSource,
  type WorkspaceSessionProvider,
} from '../auth/workspace-session-provider.js';
import { createBaseApp, type CreateBaseAppOptions } from '../http/hono/app.js';
import { createApiRuntime, type ApiRuntime } from '../http/hono/runtime.js';

export interface CreateApiAssemblyOptions extends CreateBaseAppOptions {
  authResolver?: AuthResolver;
  workspaceSessionProvider?: WorkspaceSessionProvider;
  appFactory?: ApiDeploymentFactory;
  routes?: ApiRouteModules;
}

export interface ApiAssembly extends ApiRuntime {
  authResolver?: AuthResolver;
}

export function createApiAssembly(opts: CreateApiAssemblyOptions): ApiAssembly {
  const authResolver = opts.authResolver;
  const base = {
    ...(opts.version ? { version: opts.version } : {}),
    ...(opts.deploymentTarget ? { deploymentTarget: opts.deploymentTarget } : {}),
    ...(opts.accessContext ? { accessContext: opts.accessContext } : {}),
    ...(opts.workspaceSessionProvider
      ? { pendingResponseCookies: pendingSessionCookieSource(opts.workspaceSessionProvider) }
      : {}),
    ...(opts.trustedBrowserOrigins ? { trustedBrowserOrigins: opts.trustedBrowserOrigins } : {}),
  };
  const app = opts.appFactory
    ? opts.appFactory({ base, routes: opts.routes ?? {} })
    : createBaseApp(base);
  const runtime = createApiRuntime({ app });

  return {
    ...runtime,
    ...(authResolver ? { authResolver } : {}),
  };
}
