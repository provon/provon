import { error, redirect } from '@sveltejs/kit';
import { defaultProjectRoute } from '$lib/workspace/project-routes';
import { signInRedirectUrl } from '$lib/workspace/route-context';
import type { WorkspaceLayoutData } from '$lib/workspace/workspace-summary';
import { workbenchHostCapabilities } from '$workbench/host';
import type { Load } from '@sveltejs/kit';

export const load: Load<Record<string, string>, WorkspaceLayoutData> = async ({ parent, url }) => {
  const { session, workspace } = await parent();
  if (!session?.user?.id) {
    if (!workbenchHostCapabilities.authentication) {
      error(503, 'Local workspace session is unavailable');
    }
    throw redirect(303, signInRedirectUrl(url));
  }

  const selectedProject = workspace?.projects[0];

  if (!selectedProject) {
    if (!workbenchHostCapabilities.authentication) {
      error(503, 'Local workspace project is unavailable');
    }
    throw redirect(303, '/onboarding');
  }

  throw redirect(303, defaultProjectRoute(selectedProject));
};
