import { ApiClient } from '$lib/api/client';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import type { Load } from '@sveltejs/kit';

/**
 * Decision trial: an instant, unsaved request against a decision model.
 * Model options are filtered to providers that implement the decisions
 * endpoint, so chat models never appear in this picker.
 */
export const load = (async ({ parent, fetch, url }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const modelManifest = await getGatewayModelSelectionManifest(client, {
    endpoint: 'decisions',
  }).catch(() => null);

  return {
    projectId,
    projectSlug,
    modelOptions: modelManifest?.options ?? [],
    prefillModel: url.searchParams.get('model'),
    scrollMode: 'contained' as const,
  };
}) satisfies Load;
