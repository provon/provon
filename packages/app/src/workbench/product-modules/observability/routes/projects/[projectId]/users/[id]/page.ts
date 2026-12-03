import { apiClient } from '$lib/api/browser-client';
import { loadUserDetail } from '$lib/observability/user-detail';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ fetch, params, parent }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = apiClient.withFetch(fetch).withProject(projectId);
  const detail = await loadUserDetail(client, params.id);
  return {
    ...detail,
    projectId,
    projectSlug,
    userId: params.id,
    scrollMode: 'contained' as const,
  };
};
