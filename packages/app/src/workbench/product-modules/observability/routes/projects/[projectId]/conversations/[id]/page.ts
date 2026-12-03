import { redirect } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { listTraces } from '$lib/api/traces';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>> = async ({ fetch, params, parent }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const conversationId = params.id;

  const res = await listTraces(client, {
    limit: 1,
    query: conversationId,
    searchType: ['conversation-id'],
  });

  const latestTrace = res.traces[0] ?? null;

  if (latestTrace?.traceId) {
    redirect(
      308,
      workspaceProjectRoutes.trace(projectSlug, latestTrace.traceId, {
        search: 'view=trajectory',
      }),
    );
  }

  return {
    projectId,
    projectSlug,
    conversationId,
  };
};
