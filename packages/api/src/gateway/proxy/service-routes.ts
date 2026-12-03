import { Hono } from 'hono';
import { defaultAuthResolver } from '@provon/auth/resolver';
import { GatewayCircuitBreaker } from '@provon/gateway/attempt/circuit-breaker';
import { buildOpenAIModelList } from '@provon/gateway/openai-api/models';
import { defaultGatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import { createGatewayProxyRoutes } from '@provon/api/gateway';
import type { HandleGatewayRequestInput } from './dependencies.js';
import type {
  GatewayServiceRoutesOptions,
  GatewayServiceRequestInput,
} from './service-dependencies.js';
import { createRequestContextPlugin } from '../plugins/request-context.js';
import { createConfiguredGatewayPlugins } from '../plugins/registry.js';
import { gatewayPricingModels } from '../plugins/model-pricing.js';
import { handleGatewayRealtimeWebSocket } from '../runtime/realtime.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';

export type {
  GatewayServiceRoutesOptions,
  GatewayServiceRequestInput,
} from './service-dependencies.js';

/** Main service composition: business plugins and WebSocket mounting wrap the same HTTP implementation. */
export function createGatewayServiceRoutes(opts: GatewayServiceRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const serviceInput = (input: HandleGatewayRequestInput): GatewayServiceRequestInput => ({
    ...input,
    opts,
    authResolver,
    maxResponseCaptureBytes: opts.maxResponseCaptureBytes ?? 2 * 1024 * 1024,
    previewBytes: opts.previewBytes ?? 16 * 1024,
  });
  for (const prefix of ['/gateway/v1', '/v1']) {
    app.get(`${prefix}/realtime`, (c) => {
      let runBackgroundTask = opts.runBackgroundTask;
      try {
        const executionCtx = c.executionCtx;
        runBackgroundTask = (task) => executionCtx.waitUntil(task);
      } catch {
        /* Node has no execution context. */
      }
      return handleGatewayRealtimeWebSocket({
        opts,
        authResolver,
        runBackgroundTask,
        path: '/realtime',
        request: c.req.raw,
      });
    });
  }
  app.route(
    '/',
    createGatewayProxyRoutes({
      resolveRequestContext: async (ctx, input) => {
        const businessInput = serviceInput(input);
        const result = await createRequestContextPlugin(businessInput).phases.request_context!(ctx);
        if (result && result.kind === 'respond') return result.response;
        if (!ctx.requestContext) throw new Error('Gateway request context was not resolved');
        return ctx.requestContext;
      },
      projectRuntimeResolver: opts.projectRuntimeResolver,
      upstreamResolver: opts.upstreamResolver,
      routingResolver: opts.routingResolver,
      providerRegistry: opts.providerRegistry,
      listModels: (ctx) => {
        if (!ctx.runtimeSnapshot?.enabled)
          return jsonErrorResponse(503, 'GATEWAY_DISABLED', 'Gateway is disabled for this project');
        return buildOpenAIModelList({
          providerRegistry: opts.providerRegistry ?? defaultGatewayProviderManifestRegistry,
          runtimeSnapshot: ctx.runtimeSnapshot,
        });
      },
      createPlugins: (input, ctx) => [
        createRequestContextPlugin(serviceInput(input)),
        ...createConfiguredGatewayPlugins(serviceInput(input), [
          ...(opts.plugins ?? []),
          ...(ctx.runtimeSnapshot?.plugins ?? []),
        ]),
      ],
      loadPricingModels: (ctx, input) => gatewayPricingModels(serviceInput(input), ctx),
      executorOptions: {
        fetchImpl: opts.fetchImpl,
        modelUsageHook: opts.modelUsageHook,
        circuitBreaker: opts.circuitBreakerStore
          ? new GatewayCircuitBreaker(opts.circuitBreakerStore, opts.now ?? Date.now)
          : undefined,
        targetStateStore: opts.targetStateStore,
        baseUrlPolicy: opts.baseUrlPolicy,
      },
      maxBodyBytes: opts.maxBodyBytes,
      maxJsonBodyBytes: opts.maxJsonBodyBytes,
      gatewayRequestTimeoutMs: opts.gatewayRequestTimeoutMs,
      now: opts.now,
      generateRequestId: opts.generateRequestId,
      runBackgroundTask: opts.runBackgroundTask,
    }),
  );
  return app;
}
