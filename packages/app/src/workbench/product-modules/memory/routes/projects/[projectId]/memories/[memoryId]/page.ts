import { error } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { ApiError } from '$lib/api/errors';
import { getMemory } from '$lib/api/memories';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ params, parent, fetch }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);

  const memory = await getMemory(client, params.memoryId).catch((cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 404) {
      error(404, 'Memory not found');
    }
    throw cause;
  });

  return {
    projectId,
    projectSlug,
    memory,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;
