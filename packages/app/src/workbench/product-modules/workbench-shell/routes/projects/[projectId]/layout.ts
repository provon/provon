import { listAgentTasks } from '$lib/api/tasks';
import { ApiClient } from '$lib/api/client';
import { resolveGuardApiBaseUrl } from '$lib/workspace/public-service-base-url';
import { requirePageProject, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ params, parent, fetch, url, depends }) => {
  depends('provon:tasks');
  const parentData = (await parent()) as WorkbenchPageData;
  const { projectId, projectSlug, project } = requirePageProject(parentData, url, params.projectId);
  const client = new ApiClient({ fetch }).withProject(projectId);
  const tasksResult = await listAgentTasks(client, { limit: 50 })
    .then((result) => ({ tasks: result.tasks, error: null as string | null }))
    .catch((cause: unknown) => ({
      tasks: [],
      error: cause instanceof Error ? cause.message : 'Failed to load tasks.',
    }));

  return {
    projectId,
    projectSlug,
    project,
    tasks: tasksResult.tasks,
    tasksError: tasksResult.error,
    projectQuickstart: {
      projectId,
      activatedAt: project.activatedAt,
      apiBaseUrl: resolveGuardApiBaseUrl(url),
    },
  };
}) satisfies Load<Record<string, string>>;
