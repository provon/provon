import { ApiClient } from '$lib/api/client';
import {
  getGatewayCapabilityMatrix,
  getGatewayProviderCatalog,
  getGatewaySettings,
  listGatewayProviderKeys,
} from '$lib/api/gateway';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ fetch, parent }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const [gatewaySettings, capabilityMatrix, providerCatalog, providerKeys] = await Promise.all([
    getGatewaySettings(new ApiClient({ fetch }).withProject(projectId)),
    getGatewayCapabilityMatrix(client).catch((error: unknown) => ({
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
    projectSlug,
    gatewaySettings,
    capabilityMatrix,
    providerCatalog,
    providerKeys: {
      keys: providerKeys.keys,
      error: 'error' in providerKeys ? providerKeys.error : undefined,
    },
  };
}) satisfies Load<Record<string, string>>;
