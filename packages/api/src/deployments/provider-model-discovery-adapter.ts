import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import {
  createDrizzleGatewayProviderKeyManagementStore,
  DrizzleGatewayProviderKeyStore,
} from '@provon/meta-store/gateway/provider-key-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createProviderModelDiscoveryService } from '../gateway/management/provider-model-discovery.js';
import type { GatewayFactoryInput } from '../host-adapters/gateway-adapters.js';

export interface ProviderModelDiscoveryAdapterOptions {
  readonly credentialSecretKey: string;
  readonly gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
}

/**
 * Single Meta-Store composition for stored-key upstream model discovery.
 *
 * Both host adapter bundles — the Node host assembly
 * (`createMetaStoreApiAssemblyAdapters`) and the Cloudflare deployment
 * (`createMetaStoreGatewayDeploymentAdapters`) — must expose this exact factory
 * so the management service, and in turn the discover/enable routes, are wired
 * identically. Keeping the Drizzle construction here prevents the two
 * composition paths from drifting into a 501 "not available in this
 * deployment".
 */
export function createProviderModelDiscoveryAdapter(
  options: ProviderModelDiscoveryAdapterOptions,
): (input: GatewayFactoryInput) => ReturnType<typeof createProviderModelDiscoveryService> {
  return ({ metaDb }) =>
    createProviderModelDiscoveryService({
      keyStore: new DrizzleGatewayProviderKeyStore(metaDb as MetaDb),
      managementStore: createDrizzleGatewayProviderKeyManagementStore({
        db: metaDb as MetaDb,
        credentialSecretKey: options.credentialSecretKey,
      }),
      credentialSecretKey: options.credentialSecretKey,
      ...(options.gatewayBaseUrlPolicy ? { baseUrlPolicy: options.gatewayBaseUrlPolicy } : {}),
    });
}
