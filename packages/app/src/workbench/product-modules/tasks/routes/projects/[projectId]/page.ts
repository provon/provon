import { getTaskSourceFolders, listTaskRunners } from '$lib/api/tasks';
import { ApiClient } from '$lib/api/client';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ parent, fetch, depends }) => {
  depends('provon:task-source-folders');
  const { projectId, projectSlug, project } = (await parent()) as {
    projectId: string;
    projectSlug: string;
    project: { name: string };
  };
  const client = new ApiClient({ fetch }).withProject(projectId);

  const [runnersResult, sourceFoldersResult] = await Promise.all([
    listTaskRunners(client)
      .then((result) => ({ runners: result.runners, error: null as string | null }))
      .catch((cause: unknown) => ({
        runners: [],
        error: cause instanceof Error ? cause.message : 'Failed to load task runners.',
      })),
    getTaskSourceFolders(client)
      .then((result) => ({
        sourceFolderBindings: result.bindings,
        canConfigure: result.can_configure,
        error: null as string | null,
      }))
      .catch((cause: unknown) => ({
        sourceFolderBindings: [],
        canConfigure: false,
        error: cause instanceof Error ? cause.message : 'Failed to load project folders.',
      })),
  ]);

  return {
    projectId,
    projectSlug,
    projectName: project.name,
    runners: runnersResult.runners,
    runnersError: runnersResult.error,
    sourceFolderBindings: sourceFoldersResult.sourceFolderBindings,
    canConfigureSourceFolders: sourceFoldersResult.canConfigure,
    sourceFoldersError: sourceFoldersResult.error,
  };
}) satisfies Load<Record<string, string>>;
