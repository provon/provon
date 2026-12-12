import { redirect } from '@sveltejs/kit';
import type { WorkspaceProject } from '@provon/api/workbench/api-types';
import type { GuardrailProfile } from '@provon/guardrails/profile';
import { ApiClient } from '$lib/api/client';
import { getGatewayGuardrailProfile } from '$lib/api/gateway';
import { getInitialWorkspaceDefaults, getWorkspaceSummary } from '$lib/api/workspace';
import { authPageHref } from '$lib/auth/auth-page-url';
import { defaultProjectRoute, workspaceProjectRoutes } from '$lib/workspace/project-routes';
import {
  resolveGatewayBaseUrl,
  resolveGuardApiBaseUrl,
} from '$lib/workspace/public-service-base-url';
import type { WorkspaceLayoutData } from '$lib/workspace/workspace-summary';
import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';
import type { Load } from '@sveltejs/kit';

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
    step === 'connect' || step === 'rule' || step === 'discover'
      ? workspace.projects.find(
          (project) => project.id === requestedProject || project.slug === requestedProject,
        )
      : undefined;

  if (stepProject && step === 'connect') {
    return {
      stage: 'connect',
      project: stepProject,
      backHref: workspaceStepHref(stepProject),
      ruleHref: ruleOnboardingHref(stepProject),
      homeHref: workspaceProjectRoutes.dashboard(stepProject.slug),
      gatewayBaseUrl: resolveGatewayBaseUrl(url),
      apiBaseUrl: resolveGuardApiBaseUrl(url),
      postProvisionRedirect: postProvisionRedirect ?? null,
    };
  }

  if (stepProject && step === 'rule') {
    // Route-owned initial read for FirstRuleSetup; a failure is surfaced by
    // the component's retry state instead of failing the whole onboarding step.
    let initialProfile: GuardrailProfile | null = null;
    let initialLoadError: string | null = null;
    try {
      initialProfile = await getGatewayGuardrailProfile(
        new ApiClient({ fetch }).withProject(stepProject.id),
      );
    } catch {
      initialLoadError = 'Could not load the current guardrail configuration.';
    }
    return {
      stage: 'rule',
      project: stepProject,
      workspaceHref: workspaceStepHref(stepProject),
      backHref: connectOnboardingHref(stepProject),
      discoverHref: discoverOnboardingHref(stepProject),
      homeHref: workspaceProjectRoutes.dashboard(stepProject.slug),
      initialProfile,
      initialLoadError,
      postProvisionRedirect: postProvisionRedirect ?? null,
    };
  }

  if (stepProject && step === 'discover') {
    return {
      stage: 'discover',
      project: stepProject,
      backHref: ruleOnboardingHref(stepProject),
      connectHref: connectOnboardingHref(stepProject),
      homeHref: workspaceProjectRoutes.dashboard(stepProject.slug),
      postProvisionRedirect: postProvisionRedirect ?? null,
    };
  }

  const existingProject = workspace.projects[0];
  // Only auto-forward to Home when the account already has a project AND the
  // user did not explicitly return to the naming step to rename it.
  if (existingProject && step !== 'workspace') {
    throw redirect(303, defaultProjectRoute(existingProject));
  }

  const ownedOrganization = workspace.organizations.find(
    (organization) => organization.role === 'OWNER',
  );
  return {
    stage: 'workspace',
    organizationName: ownedOrganization?.name ?? '',
    organizationNamePlaceholder: defaults.organizationNamePlaceholder,
    projectName: existingProject?.name ?? '',
    projectNamePlaceholder: defaults.projectNamePlaceholder,
    postProvisionRedirect: postProvisionRedirect ?? null,
  };
};

function connectOnboardingHref(project: WorkspaceProject): string {
  const search = new URLSearchParams({
    step: 'connect',
    project: project.slug,
  });
  return `/onboarding?${search}`;
}

function ruleOnboardingHref(project: WorkspaceProject): string {
  const search = new URLSearchParams({
    step: 'rule',
    project: project.slug,
  });
  return `/onboarding?${search}`;
}

function discoverOnboardingHref(project: WorkspaceProject): string {
  const search = new URLSearchParams({
    step: 'discover',
    project: project.slug,
  });
  return `/onboarding?${search}`;
}

function workspaceStepHref(project: WorkspaceProject): string {
  const search = new URLSearchParams({
    step: 'workspace',
    project: project.slug,
  });
  return `/onboarding?${search}`;
}
