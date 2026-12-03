import { ApiClient } from '$lib/api/client';
import { getProjectApiKeysView } from '$lib/api/project-api-keys';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ fetch, parent }) => {
  const { projectId } = (await parent()) as { projectId: string };
  const view = await getProjectApiKeysView(new ApiClient({ fetch }).withProject(projectId));
  return {
    project: {
      ...view.project,
      apiKeys: view.apiKeys,
    },
  };
}) satisfies Load<Record<string, string>>;
