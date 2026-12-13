import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { composeGatewayUpstreamResolvers } from '@provon/gateway/routing/upstream-resolvers';
import {
  createGatewayUsageLimitStore,
  InMemoryGatewayUsageRuntimeStateStore,
} from '@provon/gateway/usage/limits';
import { PermissiveGatewayModelUsageHook } from '@provon/gateway/usage/usage-hook';
import { DrizzleProjectApiKeyAuthResolver } from '@provon/meta-store/auth/project-api-key-auth-resolver';
import {
  createDrizzleGatewayCapabilityMatrixResolver,
  createDrizzleGatewayProviderKeyManagementStore,
} from '@provon/meta-store/gateway/provider-key-store';
import { createDrizzleGatewayUsagePolicyStore } from '@provon/meta-store/gateway/usage-limit-store';
import { createDrizzleModelPricingStore } from '@provon/meta-store/model-pricing/model-pricing-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { ProjectApiKeyRequestResolver } from '../auth/project-api-key-request-resolver.js';
import {
  createGatewayByokResolver,
  createGatewayProjectRuntimeResolver,
  createGatewayRoutingResolver,
} from '../gateway/runtime/resolvers.js';
import {
  createManagedProviderRoutingResolver,
  createManagedProviderUpstreamResolver,
} from '@provon/gateway/routing/managed-upstream';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import {
  cacheGatewayProjectRuntimeResolver,
  cacheModelPricingStore,
  createGatewayRuntimeCacheScope,
  type GatewayRuntimeCache,
  type GatewayRuntimeCacheScope,
} from '../gateway/runtime/cache.js';
import { createProviderModelDiscoveryAdapter } from './provider-model-discovery-adapter.js';
import type { GatewayDeploymentAdapters } from './gateway.js';

export interface CreateMetaStoreGatewayDeploymentAdaptersOptions {
  readonly credentialSecretKey: string;
  readonly gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  readonly gatewayProviderRegistry?: GatewayProviderRegistry;
  readonly gatewayUsageRuntimeState?: GatewayUsageRuntimeStateStore;
  readonly gatewayModelUsageHook?: GatewayModelUsageHook;
  readonly gatewayTargetStateStore?: GatewayTargetStateStore;
  readonly gatewayTargetStateLoadSignals?: boolean;
  readonly gatewayRuntimeCache?: GatewayRuntimeCache;
  readonly gatewayRuntimeCacheScope?: GatewayRuntimeCacheScope;
  readonly gatewayRuntimeCacheTtlMs?: number;
  readonly managedProvider?: ManagedProviderProject | null;
  readonly runBackgroundTask?: (task: Promise<void>) => void;
  readonly createObservabilityServices?: GatewayDeploymentAdapters['createObservabilityServices'];
}

export function createMetaStoreGatewayDeploymentAdapters(
  options: CreateMetaStoreGatewayDeploymentAdaptersOptions,
): GatewayDeploymentAdapters {
  const gatewayUsageRuntimeState =
    options.gatewayUsageRuntimeState ?? new InMemoryGatewayUsageRuntimeStateStore();
  const gatewayModelUsageHook =
    options.gatewayModelUsageHook ?? new PermissiveGatewayModelUsageHook();
  const runtimeCacheOptions = {
    ...(options.gatewayRuntimeCache ? { cache: options.gatewayRuntimeCache } : {}),
    cacheScope: options.gatewayRuntimeCacheScope ?? createGatewayRuntimeCacheScope(),
    ...(options.gatewayRuntimeCacheTtlMs !== undefined
      ? { ttlMs: options.gatewayRuntimeCacheTtlMs }
      : {}),
    ...(options.runBackgroundTask ? { runBackgroundTask: options.runBackgroundTask } : {}),
  };
  return {
    createAuthResolver: ({ metaDb }) =>
      new ProjectApiKeyRequestResolver(
        new DrizzleProjectApiKeyAuthResolver(metaDb as MetaDb, {
          ...(options.runBackgroundTask ? { runBackgroundTask: options.runBackgroundTask } : {}),
        }),
      ),
    ...(options.createObservabilityServices
      ? { createObservabilityServices: options.createObservabilityServices }
      : {}),
    createGatewayUpstreamResolver: ({ metaDb }) => {
      const byok = createGatewayByokResolver({
        db: metaDb as MetaDb,
        credentialSecretKey: options.credentialSecretKey,
        ...(options.gatewayProviderRegistry
          ? { providerRegistry: options.gatewayProviderRegistry }
          : {}),
        ...(options.gatewayBaseUrlPolicy ? { baseUrlPolicy: options.gatewayBaseUrlPolicy } : {}),
        ...(options.gatewayTargetStateStore
          ? { targetStateStore: options.gatewayTargetStateStore }
          : {}),
        ...(options.gatewayTargetStateLoadSignals !== undefined
          ? { targetStateLoadSignals: options.gatewayTargetStateLoadSignals }
          : {}),
        ...(options.gatewayRuntimeCache
          ? {
              targetProjectionCache: options.gatewayRuntimeCache,
              ...(options.gatewayRuntimeCacheTtlMs !== undefined
                ? { targetProjectionCacheTtlMs: options.gatewayRuntimeCacheTtlMs }
                : {}),
            }
          : {}),
      });
      if (!options.managedProvider) return byok;
      return composeGatewayUpstreamResolvers([
        createManagedProviderUpstreamResolver(options.managedProvider),
        byok,
      ]);
    },
    createGatewayTargetStateStore: () => options.gatewayTargetStateStore,
    createGatewayProjectRuntimeResolver: ({ metaDb }) => {
      const resolver = createGatewayProjectRuntimeResolver({
        db: metaDb as MetaDb,
        ...(options.gatewayProviderRegistry
          ? { providerRegistry: options.gatewayProviderRegistry }
          : {}),
      });
      return cacheGatewayProjectRuntimeResolver(resolver, runtimeCacheOptions);
    },
    createGatewayRoutingResolver: ({ metaDb }) => {
      const byok = createGatewayRoutingResolver({
        db: metaDb as MetaDb,
        ...(options.gatewayProviderRegistry
          ? { providerRegistry: options.gatewayProviderRegistry }
          : {}),
      });
      if (!options.managedProvider) return byok;
      const builtin = createManagedProviderRoutingResolver(options.managedProvider);
      return (input) =>
        input.reference.raw.trim().toLowerCase().startsWith('provon/')
          ? builtin(input)
          : byok(input);
    },
    createGatewayCapabilityMatrixResolver: ({ metaDb }) =>
      createDrizzleGatewayCapabilityMatrixResolver({
        db: metaDb as MetaDb,
        ...(options.gatewayProviderRegistry
          ? { manifests: options.gatewayProviderRegistry.manifests }
          : {}),
      }),
    createGatewayProviderKeyManager: ({ metaDb }) =>
      createDrizzleGatewayProviderKeyManagementStore({
        db: metaDb as MetaDb,
        credentialSecretKey: options.credentialSecretKey,
      }),
    createGatewayProviderModelDiscovery: createProviderModelDiscoveryAdapter({
      credentialSecretKey: options.credentialSecretKey,
      ...(options.gatewayBaseUrlPolicy
        ? { gatewayBaseUrlPolicy: options.gatewayBaseUrlPolicy }
        : {}),
    }),
    createModelPricingStore: ({ metaDb }) => {
      const store = createDrizzleModelPricingStore({ db: metaDb as MetaDb });
      return cacheModelPricingStore(store, runtimeCacheOptions);
    },
    createGatewayModelUsageHook: () => gatewayModelUsageHook,
    createGatewayUsageLimitStore: ({ metaDb }) =>
      createGatewayUsageLimitStore({
        policies: createDrizzleGatewayUsagePolicyStore({ db: metaDb as MetaDb }),
        runtimeState: gatewayUsageRuntimeState,
      }),
  };
}
