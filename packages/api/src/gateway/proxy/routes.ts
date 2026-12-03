import { Hono, type Context } from 'hono';
import { hashGatewayAttemptSpanId } from '@provon/gateway/attempt/attempt-ids';
import { createGatewayRequestId } from '@provon/gateway/request/request-ids';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import { GATEWAY_ENDPOINT_CAPABILITIES } from '@provon/gateway/providers/endpoints';
import { handleGatewayRequest, handleGatewayModelsRequest } from './request.js';
import type { GatewayProxyRoutesOptions, HandleGatewayRequestInput } from './dependencies.js';

export type { GatewayProxyRoutesOptions, HandleGatewayRequestInput } from './dependencies.js';
export const DEFAULT_GATEWAY_REQUEST_TIMEOUT_MS = 60_000;

/** HTTP mounting only; no main-service business composition is imported. */
export function createGatewayProxyRoutes(opts: GatewayProxyRoutesOptions): Hono {
  const app = new Hono();
  const now = opts.now ?? Date.now;
  const executor = new GatewayAttemptExecutor({
    ...opts.executorOptions,
    now,
    providerRegistry: opts.providerRegistry ?? opts.executorOptions?.providerRegistry,
    generateSpanId:
      opts.executorOptions?.generateSpanId ??
      ((attempt, requestSpanId) =>
        hashGatewayAttemptSpanId({
          requestSpanId,
          index: attempt.index,
          provider: attempt.provider,
        })),
  });
  const inputFor = (c: Context, path: string): HandleGatewayRequestInput => ({
    opts,
    executor,
    now,
    generateRequestId: opts.generateRequestId ?? (() => createGatewayRequestId()),
    maxBodyBytes: opts.maxBodyBytes ?? 8 * 1024 * 1024,
    maxJsonBodyBytes: opts.maxJsonBodyBytes ?? 4 * 1024 * 1024,
    gatewayRequestTimeoutMs: opts.gatewayRequestTimeoutMs ?? DEFAULT_GATEWAY_REQUEST_TIMEOUT_MS,
    runBackgroundTask: backgroundTaskRunnerForRequestContext(
      c,
      opts.runBackgroundTask ?? defaultBackgroundTaskRunner,
    ),
    path,
    request: c.req.raw,
  });
  const prefixes = ['/gateway/v1', '/v1'];
  if (opts.endpoints) {
    for (const endpoint of opts.endpoints) {
      if (
        !endpoint.path.startsWith('/') ||
        endpoint.path.includes('*') ||
        endpoint.path === '/realtime'
      ) {
        throw new Error(`Invalid Gateway HTTP endpoint: ${endpoint.path}`);
      }
      for (const prefix of prefixes) {
        app.on(endpoint.method.toUpperCase(), `${prefix}${endpoint.path}`, async (c) => {
          const input = inputFor(c, endpoint.path);
          return endpoint.path === '/models'
            ? handleGatewayModelsRequest(input)
            : handleGatewayRequest(input);
        });
      }
    }
  } else {
    for (const prefix of prefixes) {
      app.get(`${prefix}/models`, (c) => handleGatewayModelsRequest(inputFor(c, '/models')));
      app.get(`${prefix}/models/:model`, (c) =>
        handleGatewayModelsRequest(inputFor(c, '/models'), c.req.param('model')),
      );
    }
    app.all('/gateway/v1/*', (c) =>
      handleGatewayRequest(inputFor(c, new URL(c.req.url).pathname.slice('/gateway/v1'.length))),
    );
    const paths = new Set(
      GATEWAY_ENDPOINT_CAPABILITIES.flatMap((capability) => capability.paths).filter(
        (path) =>
          path.startsWith('/v1/') && path !== '/v1/realtime' && !path.startsWith('/v1/models'),
      ),
    );
    for (const path of paths) {
      app.all(path, (c) =>
        handleGatewayRequest(inputFor(c, new URL(c.req.url).pathname.slice('/v1'.length))),
      );
    }
  }
  return app;
}

function backgroundTaskRunnerForRequestContext(
  context: Context,
  fallback: (task: Promise<void>) => void,
): (task: Promise<void>) => void {
  try {
    const executionCtx = context.executionCtx;
    if (typeof executionCtx.waitUntil === 'function') return (task) => executionCtx.waitUntil(task);
  } catch {
    /* Node has no execution context. */
  }
  return fallback;
}
function defaultBackgroundTaskRunner(task: Promise<void>): void {
  task.catch((error) => console.error('Gateway background task failed', error));
}
