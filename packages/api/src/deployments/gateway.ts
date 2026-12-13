import type { AuthResolver } from '@provon/auth/resolver';
import type { CircuitBreakerStore } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayCapabilityMatrixResolver } from '@provon/gateway/providers/capabilities';
import type {
  GatewayProjectRuntimeResolver,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import type { ProviderModelDiscoveryService } from '../gateway/management/provider-model-discovery.js';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayRoutingResolver } from '@provon/gateway/routing/resolve';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import type {
  GatewayUsageLimitStore,
  GatewayUsageEventPublisher,
} from '@provon/gateway/usage/limits';
import type { ModelPricingStore } from '@provon/model-pricing/types';
import type { BlobStore } from '@provon/observability/blob-store';
import type { GatewayTelemetrySink } from '../gateway/telemetry-sink.js';
import { createGatewayServiceRoutes } from '../gateway/proxy/service-routes.js';
import { createApiRuntime, type ApiRuntime } from '../http/hono/runtime.js';
import { createBaseApp } from '../http/hono/app.js';
import type { MetaDatabase } from '../host-adapters/meta-database.js';
import type {
  MetaDbFactoryInput,
  ObservabilityFactoryInput,
  StandaloneObservabilityServices,
} from '../host-adapters/observability-adapters.js';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import type { GatewayExecutionClient } from '../gateway/runtime/execution-client.js';
import { createGatewayRuntimeServices } from '../gateway/runtime/services.js';
import type { GatewayRuntimeRequestScope } from '../gateway/runtime/services.js';
import { createGatewayManagementServices } from '../gateway/management-services.js';

/**
 * The gateway as deployed by `services/cloudflare`
 * (`wrangler.gateway.toml` -> `src/gateway/entry.ts`).
 *
 * A separate Worker from the API, so it composes its own runtime rather than
 * selecting from `ApiRouteModules`. On Node there is no equivalent file: that
 * deployment is a single process and mounts the same proxy in-process via the
 * `gatewayProxy` route module.
 */
export interface GatewayDeploymentAdapters {
  createAuthResolver?(input: MetaDbFactoryInput): AuthResolver | undefined;
  createObservabilityServices?(input: ObservabilityFactoryInput): StandaloneObservabilityServices;
  createGatewayUpstreamResolver(input: MetaDbFactoryInput): GatewayUpstreamResolver;
  createGatewayProjectRuntimeResolver?(
    input: MetaDbFactoryInput,
  ): GatewayProjectRuntimeResolver | undefined;
  createGatewayRoutingResolver?(input: MetaDbFactoryInput): GatewayRoutingResolver | undefined;
  createGatewayCapabilityMatrixResolver?(
    input: MetaDbFactoryInput,
  ): GatewayCapabilityMatrixResolver | undefined;
  createGatewayProviderKeyManager?(
    input: MetaDbFactoryInput,
  ): GatewayProviderKeyManagementStore | undefined;
  createGatewayProviderModelDiscovery?(
    input: MetaDbFactoryInput,
  ): ProviderModelDiscoveryService | undefined;
  createModelPricingStore?(input: MetaDbFactoryInput): ModelPricingStore | undefined;
  createGatewayModelUsageHook?(input: MetaDbFactoryInput): GatewayModelUsageHook | undefined;
  createGatewayUsageLimitStore?(input: MetaDbFactoryInput): GatewayUsageLimitStore | undefined;
  createGatewayCircuitBreakerStore?(input: MetaDbFactoryInput): CircuitBreakerStore | undefined;
  createGatewayTargetStateStore?(input: MetaDbFactoryInput): GatewayTargetStateStore | undefined;
}

export interface GatewayDeploymentOptions {
  deploymentTarget: string;
  config: {
    readonly version: string;
  };
  metaDb: MetaDatabase;
  adapters: GatewayDeploymentAdapters;
  blobStore?: BlobStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  gatewayFetchImpl?: typeof fetch;
  gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  gatewayProviderRegistry?: GatewayProviderRegistry;
  maxGatewayBodyBytes?: number;
  runBackgroundTask?: (task: Promise<void>) => void;
  usageEventPublisher?: GatewayUsageEventPublisher;
  /** Managed provider project; absent means no managed models are served. */
  managedProvider?: ManagedProviderProject | null;
  modelCreditReservationPricing?: import('../gateway/plugins/model-credit-reservation.js').ModelCreditReservationPricing;
}

export interface GatewayDeployment extends ApiRuntime {
  authResolver?: AuthResolver;
  modelInvoker: GatewayModelClient;
  executionClient: GatewayExecutionClient;
  createRequestScope(runBackgroundTask: (task: Promise<void>) => void): GatewayRuntimeRequestScope;
  gatewayModelUsageHook?: GatewayModelUsageHook;
  gatewayUsageLimitStore?: GatewayUsageLimitStore;
  observability?: StandaloneObservabilityServices & { blobStore?: BlobStore };
}

export function createGatewayDeployment(opts: GatewayDeploymentOptions): GatewayDeployment {
  const observability = opts.adapters.createObservabilityServices
    ? opts.adapters.createObservabilityServices({
        metaDb: opts.metaDb,
        ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
      })
    : undefined;
  const authResolver = opts.adapters.createAuthResolver?.({ metaDb: opts.metaDb });
  const management = createGatewayManagementServices({
    metaDb: opts.metaDb,
    observability: observability ?? {},
    adapters: opts.adapters,
  });
  const gatewayRuntime = createGatewayRuntimeServices({
    metaDb: opts.metaDb,
    observability: observability ?? {},
    management,
    adapters: opts.adapters,
    ...(opts.gatewayTelemetrySink ? { gatewayTelemetrySink: opts.gatewayTelemetrySink } : {}),
    ...(opts.gatewayBaseUrlPolicy ? { gatewayBaseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
    ...(opts.gatewayProviderRegistry
      ? { gatewayProviderRegistry: opts.gatewayProviderRegistry }
      : {}),
    ...(opts.gatewayFetchImpl ? { gatewayFetchImpl: opts.gatewayFetchImpl } : {}),
    ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    ...(opts.maxGatewayBodyBytes !== undefined
      ? { maxGatewayBodyBytes: opts.maxGatewayBodyBytes }
      : {}),
    ...(opts.runBackgroundTask ? { runBackgroundTask: opts.runBackgroundTask } : {}),
    ...(opts.usageEventPublisher ? { usageEventPublisher: opts.usageEventPublisher } : {}),
    ...(opts.modelCreditReservationPricing
      ? { modelCreditReservationPricing: opts.modelCreditReservationPricing }
      : {}),
    ...(opts.managedProvider ? { managedProvider: opts.managedProvider } : {}),
  });
  if (!gatewayRuntime) {
    throw new Error('Gateway deployment requires an upstream resolver.');
  }
  const app = createBaseApp({
    deploymentTarget: opts.deploymentTarget,
    version: opts.config.version,
  });
  app.route(
    '/',
    createGatewayServiceRoutes({
      ...gatewayRuntime.routes,
      ...(authResolver ? { authResolver } : {}),
    }),
  );
  const api = createApiRuntime({ app });

  return {
    ...api,
    modelInvoker: gatewayRuntime.modelInvoker,
    executionClient: gatewayRuntime.executionClient,
    createRequestScope: gatewayRuntime.createRequestScope,
    ...(management.gatewayModelUsageHook
      ? { gatewayModelUsageHook: management.gatewayModelUsageHook }
      : {}),
    ...(management.gatewayUsageLimitStore
      ? { gatewayUsageLimitStore: management.gatewayUsageLimitStore }
      : {}),
    ...(authResolver ? { authResolver } : {}),
    ...(observability
      ? {
          observability: {
            ...observability,
            ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
          },
        }
      : {}),
  };
}
