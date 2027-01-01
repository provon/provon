import type { WorkspaceProject } from '@provon/api/workbench/api-types';
import { setActiveProjectContext } from '$lib/workspace/state';
import { onboardingStepHref } from './onboarding-steps';
import { rememberProvisionedApiKey } from './provisioned-api-key';
import { navigateAfterWorkspaceProvision } from './workspace-provision-navigation';

/**
 * Sends a newly created project into the same Connect → Rule tour the first-run
 * onboarding uses, so every new project starts from the same setup chain. The
 * one-time API key (when the create response carried one) rides in module memory
 * and never enters the URL or history.
 */
export async function continueNewProjectSetup(
  project: Pick<WorkspaceProject, 'id' | 'slug'>,
  apiKey: string | null | undefined,
): Promise<void> {
  rememberProvisionedApiKey(project.id, apiKey);
  setActiveProjectContext(project.id);
  await navigateAfterWorkspaceProvision(onboardingStepHref('connect', project));
}
