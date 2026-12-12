import type { TelemetrySpanMetering } from '../../bindings/telemetry-metering.js';
import type { BlobStore } from '@provon/observability/blob-store';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import { InMemoryCircuitBreakerStore } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { InMemoryGatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { GatewayUsageEventPublisher } from '@provon/gateway/usage/limits';
import type { ApiAssemblyAdapters } from '../../host-adapters/assembly-adapters.js';
import type { ObservabilityServices } from '../../host-adapters/observability-adapters.js';
import type { MetaDatabase } from '../../host-adapters/meta-database.js';
import type { GatewayTelemetrySink } from '../telemetry-sink.js';
import { gatewayFactoryInput, type GatewayManagementServices } from '../management-services.js';
import { createGatewayInvokeDepsFromRoutes } from './invoker-deps.js';
import { invokeGateway } from './invoker.js';
import { GatewayModelInvoker, type GatewayModelClient } from './model-invoker.js';
import type { GatewayServiceRoutesOptions } from '../proxy/service-dependencies.js';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import type { ModelCreditReservationPluginDeps } from '../plugins/model-credit-reservation.js';
import { noHoldModelCreditReservationPricing } from '../plugins/model-credit-reservation.js';
import type { GatewayExecutionClient } from './execution-client.js';

export { GatewayInvokeError } from '../invoke-error.js';

export interface CreateGatewayRuntimeServicesOptions {
  telemetryMetering?: TelemetrySpanMetering;
  metaDb: MetaDatabase;
  observability: Partial<ObservabilityServices>;
  management: GatewayManagementServices;
  adapters: Pick<
    ApiAssemblyAdapters,
    | 'createGatewayUpstreamResolver'
    | 'createGatewayRoutingResolver'
    | 'createGatewayCircuitBreakerStore'
    | 'createGatewayTargetStateStore'
  >;
  blobStore?: BlobStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  gatewayFetchImpl?: typeof fetch;
  gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  gatewayProviderRegistry?: GatewayProviderRegistry;
  maxGatewayBodyBytes?: number;
  runBackgroundTask?: (task: Promise<void>) => void;
  usageEventPublisher?: GatewayUsageEventPublisher;
  managedProvider?: ManagedProviderProject | null;
  modelCreditReservationPricing?: import('../plugins/model-credit-reservation.js').ModelCreditReservationPricing;
}

export interface GatewayRuntimeServices {
  routes: GatewayServiceRoutesOptions;
  modelInvoker: GatewayModelClient;
  executionClient: GatewayExecutionClient;
  createRequestScope(runBackgroundTask: (task: Promise<void>) => void): GatewayRuntimeRequestScope;
}

export interface GatewayRuntimeRequestScope {
  modelInvoker: GatewayModelClient;
  executionClient: GatewayExecutionClient;
}

export type GatewayRuntimeServicesFactory = (
  opts: CreateGatewayRuntimeServicesOptions,
) => GatewayRuntimeServices | undefined;

export function createGatewayRuntimeServices(
  opts: CreateGatewayRuntimeServicesOptions,
): GatewayRuntimeServices | undefined {
  const input = gatewayFactoryInput(opts.metaDb, opts.observability);
  const gatewayUpstreamResolver = opts.adapters.createGatewayUpstreamResolver?.(input);
  if (!gatewayUpstreamResolver) return undefined;

  const gatewayRoutingResolver = opts.adapters.createGatewayRoutingResolver?.(input);
  const gatewayCircuitBreakerStore =
    opts.adapters.createGatewayCircuitBreakerStore?.(input) ?? new InMemoryCircuitBreakerStore();
  const gatewayTargetStateStore =
    opts.adapters.createGatewayTargetStateStore?.(input) ?? new InMemoryGatewayTargetStateStore();

  const modelCreditReservationDeps: ModelCreditReservationPluginDeps | undefined = opts.management
    .gatewayModelUsageHook
    ? {
        usageHook: opts.management.gatewayModelUsageHook,
        now: Date.now,
        pricing: opts.modelCreditReservationPricing ?? noHoldModelCreditReservationPricing,
        holdGatewayEvents: true,
      }
    : undefined;
  const routes: GatewayServiceRoutesOptions = {
    ...(opts.telemetryMetering ? { telemetryMetering: opts.telemetryMetering } : {}),
    upstreamResolver: gatewayUpstreamResolver,
    ...(opts.managedProvider ? { managedProvider: opts.managedProvider } : {}),
    ...(modelCreditReservationDeps ? { modelCreditReservationDeps } : {}),
    ...(opts.observability.traceStore ? { traceStore: opts.observability.traceStore } : {}),
    ...(opts.management.gatewayProjectRuntimeResolver
      ? { projectRuntimeResolver: opts.management.gatewayProjectRuntimeResolver }
      : {}),
    ...(gatewayRoutingResolver ? { routingResolver: gatewayRoutingResolver } : {}),
    ...(opts.management.modelPricingStore
      ? { modelPricingStore: opts.management.modelPricingStore }
      : {}),
    ...(opts.management.gatewayModelUsageHook
      ? { modelUsageHook: opts.management.gatewayModelUsageHook }
      : {}),
    ...(opts.management.gatewayUsageLimitStore
      ? { usageLimitStore: opts.management.gatewayUsageLimitStore }
      : {}),
    ...(opts.usageEventPublisher ? { usageEventPublisher: opts.usageEventPublisher } : {}),
    circuitBreakerStore: gatewayCircuitBreakerStore,
    targetStateStore: gatewayTargetStateStore,
    ...(opts.gatewayBaseUrlPolicy ? { baseUrlPolicy: opts.gatewayBaseUrlPolicy } : {}),
    ...(opts.gatewayProviderRegistry ? { providerRegistry: opts.gatewayProviderRegistry } : {}),
    ...(opts.gatewayFetchImpl ? { fetchImpl: opts.gatewayFetchImpl } : {}),
    ...(opts.gatewayTelemetrySink ? { gatewayTelemetrySink: opts.gatewayTelemetrySink } : {}),
    ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    ...(opts.maxGatewayBodyBytes !== undefined ? { maxBodyBytes: opts.maxGatewayBodyBytes } : {}),
    ...(opts.runBackgroundTask ? { runBackgroundTask: opts.runBackgroundTask } : {}),
  };
  const invokeDeps = createGatewayInvokeDepsFromRoutes(routes);
  routes.modelInvoker = new GatewayModelInvoker(invokeDeps);
  const createRequestScope = (
    runBackgroundTask: (task: Promise<void>) => void,
  ): GatewayRuntimeRequestScope => {
    const requestInvokeDeps = { ...invokeDeps, runBackgroundTask };
    return {
      modelInvoker: new GatewayModelInvoker(requestInvokeDeps),
      executionClient: {
        execute: (input) => invokeGateway(requestInvokeDeps, { ...input, storeTrace: true }),
      },
    };
  };

  return {
    routes,
    modelInvoker: new GatewayModelInvoker(invokeDeps),
    executionClient: {
      execute: (input) => invokeGateway(invokeDeps, { ...input, storeTrace: true }),
    },
    createRequestScope,
  };
}
