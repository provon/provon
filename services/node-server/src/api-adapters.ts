import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { ApiAssemblyAdapters } from '@provon/api/host-adapters/assembly-adapters';
import { createMetaStoreApiAssemblyAdapters } from '@provon/api/deployments/meta-store-adapters';
import { createMetaStoreGatewayRuntimeAdapters } from '@provon/api/gateway/runtime/adapters';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { StateBackends } from './state-backends.js';
import type { DuckDBConnectionManager } from './platform/duckdb/connections.js';
import { DrizzleSystemWorkspaceCatalog } from '@provon/meta-store/workspace/workspace-store';
import { cacheProjectOrganizationResolutions } from '@provon/telemetry-store/tenant/tenant-telemetry';
import { createObservabilityServices } from './platform/duckdb/observability.js';

interface CreateApiAssemblyAdaptersOptions {
  readonly credentialSecretKey: string;
  readonly stateBackends: StateBackends;
  readonly duckDBConnections: DuckDBConnectionManager;
  readonly telemetryBackend: TelemetryDbConfig;
  /** Read connections per telemetry database; see ObservabilityServicesOptions. */
  readonly telemetryReadConnections?: number;
  readonly gatewayProviderRegistry: GatewayProviderRegistry;
  readonly gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  readonly managedProvider?: ManagedProviderProject | null;
}

export function createApiAssemblyAdapters(
  options: CreateApiAssemblyAdaptersOptions,
): ApiAssemblyAdapters {
  const controlAdapters = createMetaStoreApiAssemblyAdapters({
    credentialSecretKey: options.credentialSecretKey,
    environment: process.env,
    allowPrivateIntegrationUrls: true,
    gatewayProviderRegistry: options.gatewayProviderRegistry,
    ...(options.gatewayBaseUrlPolicy ? { gatewayBaseUrlPolicy: options.gatewayBaseUrlPolicy } : {}),
    createIngestQueue: () => options.stateBackends.createIngestQueue(),
    createTraceSummaryMaterializationQueue: () =>
      options.stateBackends.createTraceSummaryMaterializationQueue(),
    ...(options.stateBackends.gatewayUsageRuntimeState
      ? { gatewayUsageRuntimeState: options.stateBackends.gatewayUsageRuntimeState }
      : {}),
    ...(options.stateBackends.gatewayTargetStateStore
      ? { gatewayTargetStateStore: options.stateBackends.gatewayTargetStateStore }
      : {}),
    createObservabilityServices: ({ metaDb }) =>
      createObservabilityServices(
        options.telemetryBackend,
        options.duckDBConnections,
        // project -> organization is immutable; one process-lifetime memoized
        // resolver shared by every tenant-scoped telemetry operation.
        cacheProjectOrganizationResolutions(new DrizzleSystemWorkspaceCatalog(metaDb as MetaDb)),
        options.telemetryReadConnections === undefined
          ? {}
          : { readConnections: options.telemetryReadConnections },
      ),
  });
  const runtimeAdapters = createMetaStoreGatewayRuntimeAdapters({
    credentialSecretKey: options.credentialSecretKey,
    gatewayProviderRegistry: options.gatewayProviderRegistry,
    ...(options.gatewayBaseUrlPolicy ? { gatewayBaseUrlPolicy: options.gatewayBaseUrlPolicy } : {}),
    ...(options.stateBackends.gatewayTargetStateStore
      ? { gatewayTargetStateStore: options.stateBackends.gatewayTargetStateStore }
      : {}),
    ...(options.stateBackends.gatewayUsageRuntimeState
      ? { gatewayUsageRuntimeState: options.stateBackends.gatewayUsageRuntimeState }
      : {}),
    ...(options.managedProvider ? { managedProvider: options.managedProvider } : {}),
  });
  return {
    ...controlAdapters,
    ...runtimeAdapters,
    // The metadata adapter also invalidates the request snapshot on policy writes.
    createGatewayUsageLimitStore: controlAdapters.createGatewayUsageLimitStore,
  };
}
