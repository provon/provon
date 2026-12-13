import type { CircuitBreakerStore } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayCapabilityMatrixResolver } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import type { GatewayRoutingResolver } from '@provon/gateway/routing/resolve';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type {
  GatewayProjectRuntimeResolver,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayUsageLimitStore } from '@provon/gateway/usage/limits';
import type { GatewayToolCheckSettingsStore } from '@provon/meta-store/gateway/tool-check-settings';
import type { ModelPricingStore } from '@provon/model-pricing/types';
import type { ProviderModelDiscoveryService } from '../gateway/management/provider-model-discovery.js';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MetaDatabase } from './meta-database.js';

export interface GatewayFactoryInput {
  metaDb: MetaDatabase;
  traceStore?: TraceStore;
  logStore?: LogStore;
  metricStore?: MetricStore;
  summaryQueryService?: TelemetrySummaryQueryService;
}

export interface GatewayAssemblyAdapters {
  createGatewayUpstreamResolver?(input: GatewayFactoryInput): GatewayUpstreamResolver | undefined;
  createGatewayProjectRuntimeResolver?(
    input: GatewayFactoryInput,
  ): GatewayProjectRuntimeResolver | undefined;
  createGatewayRoutingResolver?(input: GatewayFactoryInput): GatewayRoutingResolver | undefined;
  createGatewayCapabilityMatrixResolver?(
    input: GatewayFactoryInput,
  ): GatewayCapabilityMatrixResolver | undefined;
  createGatewayProviderKeyManager?(
    input: GatewayFactoryInput,
  ): GatewayProviderKeyManagementStore | undefined;
  createGatewayProviderModelDiscovery?(
    input: GatewayFactoryInput,
  ): ProviderModelDiscoveryService | undefined;
  createModelPricingStore?(input: GatewayFactoryInput): ModelPricingStore | undefined;
  createGatewayModelUsageHook?(input: GatewayFactoryInput): GatewayModelUsageHook | undefined;
  createGatewayUsageLimitStore?(input: GatewayFactoryInput): GatewayUsageLimitStore | undefined;
  createGatewayToolCheckSettingsStore?(
    input: GatewayFactoryInput,
  ): GatewayToolCheckSettingsStore | undefined;
  /**
   * Provide the circuit breaker state store for gateway upstream targets.
   * Returning `undefined` falls back to a process-local in-memory store, which
   * is sufficient for single-instance deployments.
   */
  createGatewayCircuitBreakerStore?(input: GatewayFactoryInput): CircuitBreakerStore | undefined;
  createGatewayTargetStateStore?(input: GatewayFactoryInput): GatewayTargetStateStore | undefined;
}
