import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { composeGatewayUpstreamResolvers } from '@provon/gateway/routing/upstream-resolvers';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import {
  createGatewayUsageLimitStore,
  type GatewayUsageRuntimeStateStore,
} from '@provon/gateway/usage/limits';
import { PermissiveGatewayModelUsageHook } from '@provon/gateway/usage/usage-hook';
import type { ApiAssemblyAdapters } from '../../host-adapters/assembly-adapters.js';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createDrizzleGatewayUsagePolicyStore } from '@provon/meta-store/gateway/usage-limit-store';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import {
  createManagedProviderRoutingResolver,
  createManagedProviderUpstreamResolver,
} from '@provon/gateway/routing/managed-upstream';
import { createGatewayByokResolver, createGatewayRoutingResolver } from './resolvers.js';

export interface CreateMetaStoreGatewayRuntimeAdaptersOptions {
  credentialSecretKey: string;
  gatewayProviderRegistry?: GatewayProviderRegistry;
  gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  gatewayTargetStateStore?: GatewayTargetStateStore;
  gatewayTargetStateLoadSignals?: boolean;
  gatewayUsageRuntimeState?: GatewayUsageRuntimeStateStore;
  gatewayModelUsageHook?: GatewayModelUsageHook;
  managedProvider?: ManagedProviderProject | null;
}

export function createMetaStoreGatewayRuntimeAdapters(
  options: CreateMetaStoreGatewayRuntimeAdaptersOptions,
): Pick<
  ApiAssemblyAdapters,
  | 'createGatewayUpstreamResolver'
  | 'createGatewayRoutingResolver'
  | 'createGatewayTargetStateStore'
  | 'createGatewayModelUsageHook'
  | 'createGatewayUsageLimitStore'
> {
  const gatewayModelUsageHook =
    options.gatewayModelUsageHook ?? new PermissiveGatewayModelUsageHook();
  return {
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
      });
      if (!options.managedProvider) return byok;
      return composeGatewayUpstreamResolvers([
        createManagedProviderUpstreamResolver(options.managedProvider),
        byok,
      ]);
    },
    createGatewayRoutingResolver: ({ metaDb }) => {
      const byok = createGatewayRoutingResolver({
        db: metaDb as MetaDb,
        ...(options.gatewayProviderRegistry
          ? { providerRegistry: options.gatewayProviderRegistry }
          : {}),
      });
      if (!options.managedProvider) return byok;
      const managedRouting = createManagedProviderRoutingResolver(options.managedProvider);
      return (input) =>
        input.reference.raw.trim().toLowerCase().startsWith('provon/')
          ? managedRouting(input)
          : byok(input);
    },
    createGatewayTargetStateStore: () => options.gatewayTargetStateStore,
    createGatewayModelUsageHook: () => gatewayModelUsageHook,
    ...(options.gatewayUsageRuntimeState
      ? {
          createGatewayUsageLimitStore: ({ metaDb }) =>
            createGatewayUsageLimitStore({
              policies: createDrizzleGatewayUsagePolicyStore({ db: metaDb as MetaDb }),
              runtimeState: options.gatewayUsageRuntimeState!,
            }),
        }
      : {}),
  };
}
