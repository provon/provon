import { redirect } from '@sveltejs/kit';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import type { Load } from '@sveltejs/kit';

export const load = (async ({ parent }) => {
  const { projectSlug } = (await parent()) as { projectSlug: string };
  throw redirect(303, workspaceProjectRoutes.dashboard(projectSlug));
}) satisfies Load<Record<string, string>>;
