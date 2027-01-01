import type { ApiClient } from '$lib/api/client';
import {
  getGatewayCapabilityMatrix,
  getGatewayProviderCatalog,
  getGatewaySettings,
  listGatewayProviderKeys,
} from '$lib/api/gateway';
import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewaySettingsRecord } from '@provon/gateway/settings/schema';
import type { GatewayProviderCatalog } from '$lib/gateway/provider-catalog';

export interface ProvidersInventoryData {
  organization: { id: string; name: string; role: string };
  organizationSlug: string;
  gatewaySettings: GatewaySettingsRecord | null;
  capabilityMatrix: GatewayCapabilityMatrix;
  providerCatalog: GatewayProviderCatalog;
  providerKeys: { keys: GatewayProviderKeyManagementRecord[]; error?: string };
}

/**
 * Loads the provider connection inventory shared by the Settings → Models
 * section. The capability matrix and key list degrade to an explicit error
 * state instead of failing the whole surface, matching the former route load.
 */
export async function loadProvidersInventoryData(
  client: ApiClient,
  organization: ProvidersInventoryData['organization'],
  organizationSlug: string,
): Promise<ProvidersInventoryData> {
  const [gatewaySettings, capabilityMatrix, providerCatalog, providerKeys] = await Promise.all([
    getGatewaySettings(client),
    getGatewayCapabilityMatrix(client).catch((error: unknown) => ({
      generatedAt: 0,
      providers: [],
      keys: [],
      endpoints: [],
      error: error instanceof Error ? error.message : 'Could not load capability matrix',
    })),
    getGatewayProviderCatalog(client),
    listGatewayProviderKeys(client).catch((error: unknown) => ({
      keys: [],
      error: error instanceof Error ? error.message : 'Could not load Provider keys',
    })),
  ]);

  return {
    organization: {
      id: organization.id,
      name: organization.name,
      role: organization.role,
    },
    organizationSlug,
    gatewaySettings,
    capabilityMatrix,
    providerCatalog,
    providerKeys: {
      keys: providerKeys.keys,
      error: 'error' in providerKeys ? providerKeys.error : undefined,
    },
  };
}
