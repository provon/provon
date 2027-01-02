import { error, redirect } from '@sveltejs/kit';
import type { Load } from '@sveltejs/kit';
import {
  organizationSlugForProject,
  workspaceOrganizationRoutes,
} from '$lib/workspace/organization-routes';
import type { WorkspaceLayoutData } from '$lib/workspace/workspace-summary';

/**
 * Routing configuration lives in the organization Settings → Models toolbar
 * (RoutingControl popover). Keep this route as a permanent redirect so
 * bookmarks and deep links continue to work.
 */
export const load = (async ({ parent }) => {
  const { projectSlug, workspace } = (await parent()) as Partial<WorkspaceLayoutData> & {
    projectSlug?: string;
  };
  const organizationSlug = organizationSlugForProject(workspace, projectSlug);
  if (!organizationSlug) throw error(404, 'Project not found');
  throw redirect(308, `${workspaceOrganizationRoutes.models(organizationSlug)}?panel=routing`);
}) satisfies Load<Record<string, string>>;
