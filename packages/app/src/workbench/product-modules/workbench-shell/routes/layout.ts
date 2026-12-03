import { redirect } from '@sveltejs/kit';
import { isProtectedWorkbenchPath } from '@provon/auth/paths';
import { fetchWorkspaceSession } from '$lib/api/auth';
import { signInRedirectUrl } from '$lib/workspace/route-context';
import {
  WORKSPACE_DATA_DEPENDENCY,
  workspaceSummaryFromSession,
  type WorkspaceLayoutData,
} from '$lib/workspace/workspace-summary';
import type { Load } from '@sveltejs/kit';

// Workbench pages are a client-rendered SPA on every host; deployed hosts serve
// a static shell and route loads run in the browser.
export const ssr = false;
export const prerender = false;

export const load: Load<Record<string, string>> = async ({
  depends,
  fetch,
  url,
}): Promise<WorkspaceLayoutData> => {
  depends(WORKSPACE_DATA_DEPENDENCY);

  const session = await fetchWorkspaceSession(fetch);
  if (!session?.user?.id && isProtectedWorkbenchPath(url.pathname)) {
    throw redirect(303, signInRedirectUrl(url));
  }
  return {
    session,
    workspace: session?.user?.id ? workspaceSummaryFromSession(session.user) : null,
  };
};
