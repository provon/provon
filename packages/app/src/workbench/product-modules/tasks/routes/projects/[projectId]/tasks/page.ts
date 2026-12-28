import { listTaskRunners, listAgentTasks } from '$lib/api/tasks';
import { ApiClient } from '$lib/api/client';
import { isAgentTaskStatusGroup, type AgentTaskStatusGroup } from '@provon/tasks/tasks';
import type { Load } from '@sveltejs/kit';

function parseStatusFilter(value: string | null): AgentTaskStatusGroup | null {
  return isAgentTaskStatusGroup(value) ? value : null;
}

export const load = (async ({ parent, fetch, url }) => {
  const { projectId, projectSlug, taskAlertUserId } = (await parent()) as {
    projectId: string;
    projectSlug: string;
    taskAlertUserId: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const status = parseStatusFilter(url.searchParams.get('status'));

  const [runnersResult, tasksResult] = await Promise.all([
    listTaskRunners(client)
      .then((result) => ({ runners: result.runners, error: null as string | null }))
      .catch((cause: unknown) => ({
        runners: [],
        error: cause instanceof Error ? cause.message : 'Failed to load task runners.',
      })),
    listAgentTasks(client, { limit: 50, ...(status ? { status } : {}) })
      .then((result) => ({ tasks: result.tasks, error: null as string | null }))
      .catch((cause: unknown) => ({
        tasks: [],
        error: cause instanceof Error ? cause.message : 'Failed to load tasks.',
      })),
  ]);

  return {
    projectId,
    projectSlug,
    taskAlertUserId,
    runners: runnersResult.runners,
    runnersError: runnersResult.error,
    tasks: tasksResult.tasks,
    tasksError: tasksResult.error,
    status: status ?? '',
  };
}) satisfies Load<Record<string, string>>;
