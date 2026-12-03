import { hashGatewayAttemptSpanId } from '@provon/gateway/attempt/attempt-ids';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import { GatewayCircuitBreaker } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayInvokeDependencies } from './invoker.js';
import type { GatewayServiceRoutesOptions } from '../proxy/service-dependencies.js';

export function createGatewayInvokeDepsFromRoutes(
  options: GatewayServiceRoutesOptions,
): GatewayInvokeDependencies {
  const now = options.now ?? (() => Date.now());
  const executor = new GatewayAttemptExecutor({
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    now,
    ...(options.modelUsageHook ? { modelUsageHook: options.modelUsageHook } : {}),
    ...(options.circuitBreakerStore
      ? { circuitBreaker: new GatewayCircuitBreaker(options.circuitBreakerStore, now) }
      : {}),
    ...(options.targetStateStore ? { targetStateStore: options.targetStateStore } : {}),
    ...(options.baseUrlPolicy ? { baseUrlPolicy: options.baseUrlPolicy } : {}),
    ...(options.providerRegistry ? { providerRegistry: options.providerRegistry } : {}),
    generateSpanId: (attempt, requestSpanId) =>
      hashGatewayAttemptSpanId({
        requestSpanId,
        index: attempt.index,
        provider: attempt.provider,
      }),
  });

  return {
    executor,
    ...(options.modelCreditReservationDeps
      ? {
          modelCreditReservationDeps: {
            ...options.modelCreditReservationDeps,
            holdGatewayEvents: false,
          },
        }
      : {}),
    upstreamResolver: options.upstreamResolver,
    ...(options.projectRuntimeResolver
      ? { projectRuntimeResolver: options.projectRuntimeResolver }
      : {}),
    ...(options.routingResolver ? { routingResolver: options.routingResolver } : {}),
    ...(options.providerRegistry ? { providerRegistry: options.providerRegistry } : {}),
    ...(options.traceStore ? { traceStore: options.traceStore } : {}),
    ...(options.gatewayTelemetrySink ? { gatewayTelemetrySink: options.gatewayTelemetrySink } : {}),
    ...(options.modelPricingStore ? { modelPricingStore: options.modelPricingStore } : {}),
    ...(options.blobStore ? { blobStore: options.blobStore } : {}),
    ...(options.projectActivationStore
      ? { projectActivationStore: options.projectActivationStore }
      : {}),
    ...(options.traceSummaryMaterializationQueue
      ? { traceSummaryMaterializationQueue: options.traceSummaryMaterializationQueue }
      : {}),
    runBackgroundTask: options.runBackgroundTask ?? defaultBackgroundTaskRunner,
    now,
  };
}

function defaultBackgroundTaskRunner(task: Promise<void>): void {
  task.catch((error) => {
    console.error('[gateway-invoke] background task failed', error);
  });
}
