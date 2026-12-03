import {
  createNodeServer,
  type StartedServer,
  type StartServerOptions as BaseStartServerOptions,
  type WorkbenchHandlerModule,
} from './server.js';
import { createNodeDeployment } from '@provon/api/deployments/node';
import type { ApiDeploymentFactory } from '@provon/api/deployments/route-modules';

const INTERNAL_PROTOCOL_HEADER = 'x-provon-public-proto';
const INTERNAL_HOST_HEADER = 'x-provon-public-host';
const INTERNAL_PORT_HEADER = 'x-provon-public-port';

export interface StartServerOptions extends Omit<
  BaseStartServerOptions,
  'deploymentTarget' | 'productModules' | 'workbenchHandler'
> {
  serveWorkbench?: boolean;
  /**
   * Trust x-forwarded-host/proto/port from the immediate upstream proxy.
   * Defaults to PROVON_TRUST_PROXY_HEADERS, then false.
   */
  trustProxyHeaders?: boolean;
}

export type { StartedServer } from './server.js';

export async function startServer(opts: StartServerOptions = {}): Promise<StartedServer> {
  const {
    serveWorkbench = process.env.PROVON_SERVE_WORKBENCH !== '0',
    trustProxyHeaders = readTrustProxyHeaders(process.env.PROVON_TRUST_PROXY_HEADERS),
    ...runtimeOptions
  } = opts;
  const restoreEnvironment = configureProxyEnvironment(trustProxyHeaders);

  try {
    const workbenchHandler = serveWorkbench
      ? withWorkbenchOriginPolicy(await loadBuiltWorkbench(), trustProxyHeaders)
      : undefined;
    const server = await createNodeServer({
      ...runtimeOptions,
      deploymentTarget: 'node-server',
      productModules: {
        organizationManagement: true,
        apiAppFactory: apiAppFactory(trustProxyHeaders),
      },
      ...(workbenchHandler ? { workbenchHandler: async () => workbenchHandler } : {}),
    });
    let environmentRestored = false;
    return {
      ...server,
      async close(): Promise<void> {
        try {
          await server.close();
        } finally {
          if (!environmentRestored) {
            environmentRestored = true;
            restoreEnvironment();
          }
        }
      },
    };
  } catch (error) {
    restoreEnvironment();
    throw error;
  }
}

function loadBuiltWorkbench(): Promise<WorkbenchHandlerModule> {
  const moduleUrl = new URL('../dist/workbench/handler.js', import.meta.url);
  return import(moduleUrl.href) as Promise<WorkbenchHandlerModule>;
}

function withWorkbenchOriginPolicy(
  module: WorkbenchHandlerModule,
  trustProxyHeaders: boolean,
): WorkbenchHandlerModule {
  return {
    handler(request, response, next) {
      const forwardedProtocol = request.headers['x-forwarded-proto'];
      const forwardedHost = request.headers['x-forwarded-host'];
      const forwardedPort = request.headers['x-forwarded-port'];
      request.headers[INTERNAL_PROTOCOL_HEADER] = trustProxyHeaders
        ? (firstHeaderValue(forwardedProtocol) ?? 'http')
        : 'http';
      request.headers[INTERNAL_HOST_HEADER] = trustProxyHeaders
        ? (firstHeaderValue(forwardedHost) ?? request.headers.host)
        : request.headers.host;
      const publicPort = trustProxyHeaders ? firstHeaderValue(forwardedPort) : undefined;
      if (publicPort) request.headers[INTERNAL_PORT_HEADER] = publicPort;
      else delete request.headers[INTERNAL_PORT_HEADER];
      return module.handler(request, response, next);
    },
  };
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value?.split(',', 1)[0];
  return first?.trim() || undefined;
}

function apiAppFactory(trustProxyHeaders: boolean): ApiDeploymentFactory {
  if (trustProxyHeaders) return createNodeDeployment;

  return (input) => {
    const app = createNodeDeployment(input);
    const fetch = app.fetch;
    app.fetch = (request, env, executionContext) =>
      fetch(withoutForwardedOriginHeaders(request), env, executionContext);
    return app;
  };
}

function withoutForwardedOriginHeaders(request: Request): Request {
  if (
    !request.headers.has('x-forwarded-host') &&
    !request.headers.has('x-forwarded-proto') &&
    !request.headers.has('x-forwarded-port')
  ) {
    return request;
  }

  const sanitized = new Request(request);
  sanitized.headers.delete('x-forwarded-host');
  sanitized.headers.delete('x-forwarded-proto');
  sanitized.headers.delete('x-forwarded-port');
  return sanitized;
}

function readTrustProxyHeaders(value: string | undefined): boolean {
  if (value === undefined || value === '' || value === '0' || value === 'false') return false;
  if (value === '1' || value === 'true') return true;
  throw new Error('PROVON_TRUST_PROXY_HEADERS must be one of: true, false, 1, 0');
}

function configureProxyEnvironment(trustProxyHeaders: boolean): () => void {
  const values = {
    PROTOCOL_HEADER: INTERNAL_PROTOCOL_HEADER,
    HOST_HEADER: INTERNAL_HOST_HEADER,
    PORT_HEADER: INTERNAL_PORT_HEADER,
    PROVON_AUTH_TRUST_HOST: trustProxyHeaders ? 'true' : process.env.PROVON_AUTH_TRUST_HOST,
  } as const;
  const previous = new Map<string, string | undefined>();

  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
