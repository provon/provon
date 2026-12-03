import type { McpDb } from '@provon/meta-store/db/scopes';
import {
  createDrizzleMcpCatalogStore,
  type DrizzleMcpCatalogStore,
} from '@provon/meta-store/mcp/catalog-store';
import {
  createDrizzleMcpCredentialAuditStore,
  type DrizzleMcpCredentialAuditStore,
} from '@provon/meta-store/mcp/credential-audit-store';
import {
  createDrizzleMcpGatewaySettingsStore,
  type DrizzleMcpGatewaySettingsStore,
} from '@provon/meta-store/mcp/gateway-settings-store';
import {
  createDrizzleMcpPolicyStore,
  type DrizzleMcpPolicyStore,
} from '@provon/meta-store/mcp/policy-store';
import {
  createDrizzleMcpServerStore,
  type DrizzleMcpServerStore,
} from '@provon/meta-store/mcp/server-store';
import type { MetaDatabase } from '../host-adapters/meta-database.js';

/**
 * The relational MCP stores the management service and the Node tool gateway
 * share. Built once per host assembly (Node on libSQL, Worker on D1); the db
 * handle is narrowed from the opaque deployment-owned `MetaDatabase` the same
 * way every other MCP store factory in this package does.
 */
export interface McpStores {
  readonly serverStore: DrizzleMcpServerStore;
  readonly catalogStore: DrizzleMcpCatalogStore;
  readonly policyStore: DrizzleMcpPolicyStore;
  readonly credentialAuditStore: DrizzleMcpCredentialAuditStore;
  readonly gatewaySettingsStore: DrizzleMcpGatewaySettingsStore;
}

export interface CreateMcpStoresInput {
  readonly metaDb: MetaDatabase;
  readonly credentialSecretKey: string;
  readonly now?: () => number;
}

export function createMcpStores(input: CreateMcpStoresInput): McpStores {
  const db = input.metaDb as McpDb;
  return {
    serverStore: createDrizzleMcpServerStore({
      db,
      credentialSecretKey: input.credentialSecretKey,
      now: input.now,
    }),
    catalogStore: createDrizzleMcpCatalogStore({ db, now: input.now }),
    policyStore: createDrizzleMcpPolicyStore({ db, now: input.now }),
    credentialAuditStore: createDrizzleMcpCredentialAuditStore({ db, now: input.now }),
    gatewaySettingsStore: createDrizzleMcpGatewaySettingsStore({ db, now: input.now }),
  };
}
