/**
 * Self-hosted Node server bootstrap (composition root).
 *
 * Product packages own domain behavior and ports. This module selects concrete
 * Node platform implementations, starts background services, and mounts inbound
 * HTTP and WebSocket transports for the deployable server.
 */
import { createServer, type Server } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { createGatewayRealtimeUpgradeHandler } from './transport/websocket/gateway-realtime.js';
import { resolveAuthSecret } from './platform/filesystem/auth-secret.js';
import { runCleanupTasks } from './cleanup.js';
import { loadNodeServerConfig, runtimeDataDir, resolveDevelopmentMode } from './config/paths.js';
import { createNodeServerAuthEnvironment } from './config/auth-environment.js';
import {
  attachWorkbenchRuntime,
  handleWorkbenchRequest,
  isIncomingApiOwnedRequest,
  writeServerError,
} from './transport/http/workbench-handler.js';
import { createApiRuntime } from './api-runtime.js';
import { createBackgroundServices } from './background-services.js';
import { createNodeServerDatabases } from './databases.js';
import { createNodeServerResources } from './resources.js';
import { createCoordinatorLeaseFactory } from './background/scheduler/task-lease.js';
import type { StartServerOptions, StartedServer } from './server-types.js';

export type { StartedServer, StartServerOptions } from './server-types.js';
export type { WorkbenchHandlerModule } from './transport/http/workbench-handler.js';

export async function createNodeServer(opts: StartServerOptions): Promise<StartedServer> {
  const config = loadNodeServerConfig(opts);
  const development = resolveDevelopmentMode(opts);
  const authEnv = createNodeServerAuthEnvironment(process.env, {
    host: config.http.host,
  });
  const blobPath = config.blobStorage.filesystemPath ?? '.provon/blobs';
  const dataDir = runtimeDataDir(blobPath);
  const deploymentTarget = opts.deploymentTarget;
  const productModules = opts.productModules;
  const authSecret = await resolveAuthSecret({
    development,
    env: process.env,
    runtimeDataDir: dataDir,
  });

  const databases = await createNodeServerDatabases(config);
  const resources = createNodeServerResources({
    config,
    blobPath,
    jobsClient: databases.jobsClient,
    gatewayClient: databases.gatewayClient,
    authSecret,
  });
  try {
    await resources.blobStore.initialize();
  } catch (error) {
    for (const client of databases.clients) client.close();
    throw error;
  }
  const { runtime, analysisStores, gatewayRuntime } = createApiRuntime({
    deploymentTarget,
    productModules,
    config,
    databases,
    resources,
    authSecret,
    authEnv,
  });
  const backgroundServices = createBackgroundServices({
    runtime,
    analysisStores,
    databases,
    resources,
    config,
    authSecret,
    development,
    coordinatorLease: createCoordinatorLeaseFactory(databases.backgroundCoordinatorLeaseStore),
  });

  try {
    await backgroundServices.start();
  } catch (error) {
    await cleanupFailedNodeServerStart({
      stopBackgroundServices: backgroundServices.stop,
      duckDBConnections: resources.duckDBConnections,
      clients: databases.clients,
    });
    throw error;
  }

  const port = config.http.port;
  const host = config.http.host;
  const apiBinding = {
    fetch: async (request: Request) => runtime.app.fetch(request),
  };
  const apiListener = getRequestListener(runtime.app.fetch, { hostname: host });
  let workbenchModule: ReturnType<NonNullable<typeof opts.workbenchHandler>> | undefined;
  const server: Server = createServer(async (request, response) => {
    try {
      if (isIncomingApiOwnedRequest(request)) {
        await apiListener(request, response);
        return;
      }

      if (!opts.workbenchHandler) {
        response.statusCode = 404;
        response.end('Not found');
        return;
      }

      workbenchModule ??= opts.workbenchHandler();
      const { handler } = await workbenchModule;
      attachWorkbenchRuntime(request, apiBinding);
      await handleWorkbenchRequest(handler, request, response);
    } catch (error) {
      writeServerError(response, error);
    }
  });
  const gatewayRealtimeUpgradeHandler = createGatewayRealtimeUpgradeHandler({
    ...(gatewayRuntime ? { routes: gatewayRuntime.routes } : {}),
    ...(runtime.authResolver ? { authResolver: runtime.authResolver } : {}),
  });
  server.on('upgrade', (request, socket, head) => {
    if (gatewayRealtimeUpgradeHandler.handle(request, socket, head)) return;
    socket.destroy();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        reject(error);
      };
      server.once('error', onError);
      server.listen({ port, host }, () => {
        server.off('error', onError);
        resolve();
      });
    });
  } catch (error) {
    await cleanupFailedNodeServerStart({
      stopBackgroundServices: backgroundServices.stop,
      gatewayRealtimeUpgradeHandler,
      duckDBConnections: resources.duckDBConnections,
      clients: databases.clients,
    });
    throw error;
  }

  return {
    url: `http://${host}:${port}`,
    port,
    dbUrl: databases.dbUrl,
    meteringDbUrl: databases.meteringDbUrl,
    close: async () => {
      const serverStop = closeHttpServer(server);
      const backgroundServicesStop = backgroundServices.stop();
      const servicesStopped = Promise.allSettled([serverStop, backgroundServicesStop]);

      await runCleanupTasks(
        [
          () => serverStop,
          () => backgroundServicesStop,
          async () => {
            await servicesStopped;
            await gatewayRealtimeUpgradeHandler.close();
          },
          async () => {
            await servicesStopped;
            await resources.duckDBConnections.closeAll();
          },
          async () => {
            await servicesStopped;
            for (const client of databases.clients) client.close();
          },
          async () => {
            await servicesStopped;
            await resources.mcpConnectionPool.close().catch(() => undefined);
          },
        ],
        'Failed to close Node runtime resources',
      );
    },
    forceShutdown: () => {
      // Drop only this server's own inbound sockets; never touch unrelated
      // processes or the caller's global event loop beyond these handles.
      server.closeAllConnections();
      gatewayRealtimeUpgradeHandler.terminate();
      void backgroundServices.stop().catch((error) => {
        console.error('[node-server] background loop stop failed during forced shutdown', error);
      });
    },
  };
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

interface FailedNodeServerStartCleanup {
  readonly stopBackgroundServices: () => Promise<void>;
  readonly gatewayRealtimeUpgradeHandler?: { close(): Promise<void> };
  readonly duckDBConnections: { closeAll(): Promise<void> };
  readonly clients: readonly { close(): void }[];
}

async function cleanupFailedNodeServerStart(input: FailedNodeServerStartCleanup): Promise<void> {
  const backgroundServicesStopped = Promise.resolve()
    .then(() => input.stopBackgroundServices())
    .then(
      () => undefined,
      () => undefined,
    );

  await runCleanupTasks(
    [
      () => backgroundServicesStopped,
      async () => {
        await backgroundServicesStopped;
        await input.gatewayRealtimeUpgradeHandler?.close();
      },
      async () => {
        await backgroundServicesStopped;
        await input.duckDBConnections.closeAll();
      },
      async () => {
        await backgroundServicesStopped;
        for (const client of input.clients) client.close();
      },
    ],
    'Failed to clean up Node server after startup failure',
  ).catch(() => undefined);
}
