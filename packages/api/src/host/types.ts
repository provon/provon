import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { WorkspaceSessionProvider } from '../auth/workspace-session-provider.js';
import type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';
import type { MetaDatabaseConnection } from '../host-adapters/meta-database.js';

export interface PlatformServicesOptions {
  env: Record<string, string | undefined>;
  authSecret: string;
  adapters: ApiAssemblyAdapters;
  metaDatabase: MetaDatabaseConnection;
  workspaceSessionProvider?: WorkspaceSessionProvider;
  gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  gatewayProviderRegistry?: GatewayProviderRegistry;
}

export type { MetaDatabase } from '../host-adapters/meta-database.js';
