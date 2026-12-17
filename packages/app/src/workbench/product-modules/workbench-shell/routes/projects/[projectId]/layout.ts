import { ApiClient } from '$lib/api/client';
import { getRulesDocument, type RulesDocument } from '$lib/api/rules';
import { resolveGuardApiBaseUrl } from '$lib/workspace/public-service-base-url';
import { requirePageProject, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ fetch, params, parent, url }) => {
  const parentData = (await parent()) as WorkbenchPageData;
  const { projectId, projectSlug, project } = requirePageProject(parentData, url, params.projectId);

  // The quickstart's first-rule card owns its initial read here so the
  // component stays route-data driven; failure is retried inside the card.
  let initialEnforcement: RulesDocument['enforcement'] | null = null;
  let rulesLoadError: string | null = null;
  try {
    const document = await getRulesDocument(new ApiClient({ fetch }).withProject(projectId));
    initialEnforcement = document.enforcement;
  } catch {
    rulesLoadError = 'Could not load the current rules configuration.';
  }

  return {
    projectId,
    projectSlug,
    project,
    projectQuickstart: {
      projectId,
      activatedAt: project.activatedAt,
      apiBaseUrl: resolveGuardApiBaseUrl(url),
      initialEnforcement,
      rulesLoadError,
    },
  };
}) satisfies Load<Record<string, string>>;
