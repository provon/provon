import type { AuthResolver } from '@provon/auth/resolver';
import type { McpToolGateway } from '../mcp/tool-gateway.js';
import { createMcpProxyRoutes } from '../mcp/proxy/routes.js';
import { createApiRuntime, type ApiRuntime } from '../http/hono/runtime.js';
import { createBaseApp } from '../http/hono/app.js';

/**
 * The MCP tool gateway as deployed by `services/cloudflare`
 * (`wrangler.mcp.toml` -> `src/mcp/entry.ts`).
 *
 * A separate Worker from the API, so it composes its own runtime rather than
 * selecting from `ApiRouteModules`. The Worker entrypoint assembles the
 * runtime-specific pieces (D1 stores, `fetch`-based outbound pool, hosted
 * tools, runtime-state Durable Object) and passes the assembled tool gateway
 * to this factory, which owns the inbound HTTP app. On Node there is no
 * equivalent file: that deployment is a single process and mounts the same
 * proxy in-process via the `mcpProxy` route module.
 */
export interface McpDeploymentOptions {
  deploymentTarget: string;
  config: {
    readonly version: string;
  };
  authResolver: AuthResolver;
  toolGateway: McpToolGateway;
  /** Server identity advertised on MCP `initialize`. */
  serverName?: string;
  serverVersion?: string;
  /** Hostnames admitted by DNS-rebinding protection. */
  allowedHosts?: string[];
  allowedOrigins?: string[];
  maxRequestBodySize?: number;
}

export function createMcpDeployment(opts: McpDeploymentOptions): ApiRuntime {
  const app = createBaseApp({
    deploymentTarget: opts.deploymentTarget,
    version: opts.config.version,
  });
  app.route(
    '/',
    createMcpProxyRoutes({
      authResolver: opts.authResolver,
      toolGateway: opts.toolGateway,
      endpointPath: '/v1',
      ...(opts.serverName ? { serverName: opts.serverName } : {}),
      ...(opts.serverVersion ? { serverVersion: opts.serverVersion } : {}),
      ...(opts.allowedHosts ? { allowedHosts: opts.allowedHosts } : {}),
      ...(opts.allowedOrigins ? { allowedOrigins: opts.allowedOrigins } : {}),
      ...(opts.maxRequestBodySize !== undefined
        ? { maxRequestBodySize: opts.maxRequestBodySize }
        : {}),
    }),
  );
  return createApiRuntime({ app });
}
