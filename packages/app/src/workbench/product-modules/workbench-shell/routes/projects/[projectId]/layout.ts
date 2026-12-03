import { resolveGatewayBaseUrl } from '$lib/workspace/public-service-base-url';
import { requirePageProject, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ params, parent, url }) => {
  const parentData = (await parent()) as WorkbenchPageData;
  const { projectId, projectSlug, project } = requirePageProject(parentData, url, params.projectId);

  return {
    projectId,
    projectSlug,
    project,
    projectQuickstart: {
      projectId,
      activatedAt: project.activatedAt,
      gatewayBaseUrl: resolveGatewayBaseUrl(url),
    },
  };
}) satisfies Load<Record<string, string>>;
