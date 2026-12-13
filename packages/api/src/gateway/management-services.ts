import type { GatewayCapabilityMatrixResolver } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import type { GatewayProjectRuntimeResolver } from '@provon/gateway/routing/types';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayUsageLimitStore } from '@provon/gateway/usage/limits';
import type { GatewayToolCheckSettingsStore } from '@provon/meta-store/gateway/tool-check-settings';
import type { ModelPricingStore } from '@provon/model-pricing/types';
import type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';
import type { ObservabilityServices } from '../host-adapters/observability-adapters.js';
import type { GatewayFactoryInput } from '../host-adapters/gateway-adapters.js';
import type { MetaDatabase } from '../host-adapters/meta-database.js';
import type { ProviderModelDiscoveryService } from './management/provider-model-discovery.js';

export interface GatewayManagementServicesOptions {
  metaDb: MetaDatabase;
  observability: Partial<ObservabilityServices>;
  adapters: Pick<
    ApiAssemblyAdapters,
    | 'createGatewayProjectRuntimeResolver'
    | 'createGatewayCapabilityMatrixResolver'
    | 'createGatewayProviderKeyManager'
    | 'createGatewayProviderModelDiscovery'
    | 'createModelPricingStore'
    | 'createGatewayModelUsageHook'
    | 'createGatewayUsageLimitStore'
    | 'createGatewayToolCheckSettingsStore'
  >;
}

export interface GatewayManagementServices {
  gatewayProjectRuntimeResolver?: GatewayProjectRuntimeResolver;
  gatewayCapabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  gatewayProviderKeyManager?: GatewayProviderKeyManagementStore;
  gatewayProviderModelDiscovery?: ProviderModelDiscoveryService;
  modelPricingStore?: ModelPricingStore;
  /** Neutral model-inference usage hook injected by the deployment. */
  gatewayModelUsageHook?: GatewayModelUsageHook;
  gatewayUsageLimitStore?: GatewayUsageLimitStore;
  gatewayToolCheckSettingsStore?: GatewayToolCheckSettingsStore;
}

export function createGatewayManagementServices(
  opts: GatewayManagementServicesOptions,
): GatewayManagementServices {
  const input = gatewayFactoryInput(opts.metaDb, opts.observability);
  const gatewayProjectRuntimeResolver = opts.adapters.createGatewayProjectRuntimeResolver?.(input);
  const gatewayCapabilityMatrixResolver =
    opts.adapters.createGatewayCapabilityMatrixResolver?.(input);
  const gatewayProviderKeyManager = opts.adapters.createGatewayProviderKeyManager?.(input);
  const gatewayProviderModelDiscovery = opts.adapters.createGatewayProviderModelDiscovery?.(input);
  const modelPricingStore = opts.adapters.createModelPricingStore?.(input);
  const gatewayModelUsageHook = opts.adapters.createGatewayModelUsageHook?.(input);
  const gatewayUsageLimitStore = opts.adapters.createGatewayUsageLimitStore?.(input);
  const gatewayToolCheckSettingsStore = opts.adapters.createGatewayToolCheckSettingsStore?.(input);

  return {
    ...(gatewayProjectRuntimeResolver ? { gatewayProjectRuntimeResolver } : {}),
    ...(gatewayCapabilityMatrixResolver ? { gatewayCapabilityMatrixResolver } : {}),
    ...(gatewayProviderKeyManager ? { gatewayProviderKeyManager } : {}),
    ...(gatewayProviderModelDiscovery ? { gatewayProviderModelDiscovery } : {}),
    ...(modelPricingStore ? { modelPricingStore } : {}),
    ...(gatewayModelUsageHook ? { gatewayModelUsageHook } : {}),
    ...(gatewayUsageLimitStore ? { gatewayUsageLimitStore } : {}),
    ...(gatewayToolCheckSettingsStore ? { gatewayToolCheckSettingsStore } : {}),
  };
}

export function gatewayFactoryInput(
  metaDb: MetaDatabase,
  observability: Partial<ObservabilityServices>,
): GatewayFactoryInput {
  return {
    metaDb,
    ...(observability.traceStore ? { traceStore: observability.traceStore } : {}),
    ...(observability.logStore ? { logStore: observability.logStore } : {}),
    ...(observability.metricStore ? { metricStore: observability.metricStore } : {}),
    ...(observability.summaryQueryService
      ? { summaryQueryService: observability.summaryQueryService }
      : {}),
  };
}
