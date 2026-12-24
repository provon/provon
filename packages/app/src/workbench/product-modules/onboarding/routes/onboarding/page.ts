import { redirect } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { getRulesDocument, type RulesDocument } from '$lib/api/rules';
import { getInitialWorkspaceDefaults, getWorkspaceSummary } from '$lib/api/workspace';
import { authPageHref } from '$lib/auth/auth-page-url';
import { defaultProjectRoute } from '$lib/workspace/project-routes';
import {
  resolveGatewayBaseUrl,
  resolveGuardApiBaseUrl,
} from '$lib/workspace/public-service-base-url';
import type { WorkspaceLayoutData } from '$lib/workspace/workspace-summary';
import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';
import type { Load, LoadEvent } from '@sveltejs/kit';

export const load: Load<Record<string, string>, WorkspaceLayoutData> = async ({
  fetch,
  parent,
  url,
}) => {
  const { session } = await parent();
  if (!session?.user?.id) {
    throw redirect(
      303,
      authPageHref({
        callbackUrl: '/onboarding',
        includeCallbackUrl: true,
      }),
    );
  }

  const [workspace, defaults] = await Promise.all([
    getWorkspaceSummary(new ApiClient({ fetch })),
    getInitialWorkspaceDefaults(new ApiClient({ fetch })),
  ]);
  const step = url.searchParams.get('step');
  const requestedProject = url.searchParams.get('project');
  // Generic post-provision destination template. The hosting product module
  // (e.g. the SaaS billing entry) hands us an opaque same-origin path that may
  // contain the literal `{organizationId}` placeholder; we never interpret it.
  const postProvisionRedirect = normalizeInternalAuthCallbackPath(
    url.searchParams.get('postProvisionRedirect'),
  );
  const stepProject =
    step === 'connect' || step === 'rule'
      ? workspace.projects.find(
          (project) => project.id === requestedProject || project.slug === requestedProject,
        )
      : undefined;

  if (stepProject && step === 'connect') {
    return {
      stage: 'connect',
      project: stepProject,
      gatewayBaseUrl: resolveGatewayBaseUrl(url),
      apiBaseUrl: resolveGuardApiBaseUrl(url),
      postProvisionRedirect: postProvisionRedirect ?? null,
    };
  }

  if (stepProject && step === 'rule') {
    // Route-owned initial read for BaselineRulesCheck; a failure is surfaced by
    // the component's retry state instead of failing the whole onboarding step.
    const { guardrails, error } = await loadGuardrailsForProject(fetch, stepProject.id);
    return {
      stage: 'rule',
      project: stepProject,
      initialGuardrails: guardrails,
      initialLoadError: error,
      postProvisionRedirect: postProvisionRedirect ?? null,
    };
  }

  const existingProject = workspace.projects[0];
  // Only auto-forward to Home when the account already has a project AND the
  // user did not explicitly return to the naming step to rename it.
  if (existingProject && step !== 'workspace') {
    throw redirect(303, defaultProjectRoute(existingProject));
  }

  const existingOrganization =
    (existingProject
      ? workspace.organizations.find(
          (organization) => organization.id === existingProject.organizationId,
        )
      : undefined) ?? workspace.organizations.find((organization) => organization.role === 'OWNER');
  return {
    stage: 'workspace',
    organizationName: existingOrganization?.name ?? '',
    organizationNamePlaceholder: defaults.organizationNamePlaceholder,
    projectName: existingProject?.name ?? '',
    projectNamePlaceholder: defaults.projectNamePlaceholder,
    postProvisionRedirect: postProvisionRedirect ?? null,
  };
};

async function loadGuardrailsForProject(
  fetch: LoadEvent['fetch'],
  projectId: string,
): Promise<{ guardrails: RulesDocument['guardrails'] | null; error: string | null }> {
  try {
    const document = await getRulesDocument(new ApiClient({ fetch }).withProject(projectId));
    return { guardrails: document.guardrails, error: null };
  } catch {
    return { guardrails: null, error: 'Could not load the current rules configuration.' };
  }
}
