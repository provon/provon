import { goto, invalidate } from '$app/navigation';
import { WORKSPACE_DATA_DEPENDENCY } from '$lib/workspace/workspace-summary';

/**
 * Workspace provisioning changes the projects embedded in the root session
 * payload. Refresh that dependency before navigating so project layouts do not
 * validate the new slug against the pre-provisioning snapshot.
 */
export async function navigateAfterWorkspaceProvision(destination: string): Promise<void> {
  await invalidate(WORKSPACE_DATA_DEPENDENCY);
  await goto(destination);
}
