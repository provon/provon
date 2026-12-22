import { goto } from '$app/navigation';

/**
 * Workspace provisioning changes the projects embedded in the root session
 * payload. Navigate with `invalidateAll` so every load for the destination
 * re-runs against the post-provisioning session without first reloading the
 * current page at its pre-provisioning URL — that in-place reload would
 * redirect away from onboarding.
 */
export async function navigateAfterWorkspaceProvision(destination: string): Promise<void> {
  await goto(destination, { invalidateAll: true });
}
