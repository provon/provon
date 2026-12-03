import { ApiClient } from '$lib/api/client';
import { getGatewayProviderCatalog, listGatewayProviderKeys } from '$lib/api/gateway';
import type { Load } from '@sveltejs/kit';
import { listModelPrices } from '../../../../client/model-pricing';

export const load = (async ({ fetch, parent }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const [providerCatalog, providerKeys, modelPrices] = await Promise.all([
    getGatewayProviderCatalog(client),
    listGatewayProviderKeys(client).catch(() => ({ keys: [] })),
    listModelPrices(client),
  ]);

  return {
    projectId,
    projectSlug,
    providerCatalog,
    providerKeys: { keys: providerKeys.keys },
    models: modelPrices.models,
  };
}) satisfies Load<Record<string, string>>;
