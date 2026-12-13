import { error, redirect } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import {
  getGatewayProviderCatalog,
  listGatewayProviderKeys,
  getGatewaySettings,
  getGatewayModelSelectionManifest,
} from '$lib/api/gateway';
import { filterGatewayModelPricesForProvider } from '@provon/gateway/models/filters';
import { getProviderOption, normalizeGatewayProviderKey } from '$lib/gateway/provider-catalog';
import { resolveGatewayBaseUrl } from '$lib/workspace/public-service-base-url';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import { listModelPrices } from '../../../../../client/model-pricing';
import type { Load } from '@sveltejs/kit';
import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';

export const load = (async ({ fetch, params, parent, url }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const providerCatalog = await getGatewayProviderCatalog(client);
  const providerKey = normalizeGatewayProviderKey(providerCatalog, params.provider ?? '');
  const providerOption = getProviderOption(providerCatalog, providerKey);
  if (!providerOption) {
    error(404, 'Provider not found');
  }

  if (params.provider !== providerOption.value) {
    throw redirect(303, workspaceProjectRoutes.providerDetail(projectSlug, providerOption.value));
  }

  const [gatewaySettings, allProviderKeys, modelPrices, modelManifest] = await Promise.all([
    getGatewaySettings(new ApiClient({ fetch }).withProject(projectId)),
    listGatewayProviderKeys(client).catch(() => ({
      keys: [],
    })),
    listModelPrices(client),
    getGatewayModelSelectionManifest(client, {
      endpoint: 'chat-completions',
      features: ['streaming'],
    }).catch(() => null),
  ]);

  return {
    projectSlug,
    gatewaySettings,
    providerKeys: {
      keys: allProviderKeys.keys.filter((target) =>
        targetBelongsToProviderGroup(providerOption.value, target),
      ),
    },
    gatewayBaseUrl: resolveGatewayBaseUrl(url),
    providerCatalog,
    providerOption,
    models: filterGatewayModelPricesForProvider(providerOption.value, modelPrices.models),
    modelOptions: modelManifest?.options ?? [],
  };
}) satisfies Load<Record<string, string>>;
