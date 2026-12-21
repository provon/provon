import { ApiClient } from '$lib/api/client';
import { listAllMemories } from '$lib/api/memories';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ parent, fetch }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);

  const memoriesResult = await listAllMemories(client)
    .then((memories) => ({ memories, error: null }))
    .catch((cause: unknown) => ({
      memories: [],
      error: cause instanceof Error ? cause.message : 'Failed to load memories.',
    }));

  return {
    projectId,
    projectSlug,
    memories: memoriesResult.memories,
    memoriesError: memoriesResult.error,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;
