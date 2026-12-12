import type { GuardrailProfile } from '@provon/guardrails/profile';
import { ApiClient } from '$lib/api/client';
import { getGatewayGuardrailProfile } from '$lib/api/gateway';
import { resolveGuardApiBaseUrl } from '$lib/workspace/public-service-base-url';
import { requirePageProject, type WorkbenchPageData } from '$lib/workspace/route-context';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ fetch, params, parent, url }) => {
  const parentData = (await parent()) as WorkbenchPageData;
  const { projectId, projectSlug, project } = requirePageProject(parentData, url, params.projectId);

  // The quickstart's first-rule card owns its initial read here so the
  // component stays route-data driven; failure is retried inside the card.
  let initialGuardrailProfile: GuardrailProfile | null = null;
  let guardrailLoadError: string | null = null;
  try {
    initialGuardrailProfile = await getGatewayGuardrailProfile(
      new ApiClient({ fetch }).withProject(projectId),
    );
  } catch {
    guardrailLoadError = 'Could not load the current guardrail configuration.';
  }

  return {
    projectId,
    projectSlug,
    project,
    projectQuickstart: {
      projectId,
      activatedAt: project.activatedAt,
      apiBaseUrl: resolveGuardApiBaseUrl(url),
      initialGuardrailProfile,
      guardrailLoadError,
    },
  };
}) satisfies Load<Record<string, string>>;
