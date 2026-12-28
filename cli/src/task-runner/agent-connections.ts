import { dshPluginStatus, type DshPluginStatus } from '../agent-hooks/dsh-plugin.js';
import {
  hasInstalledHooks,
  hookInstallationStatuses,
  type HookTargetStatus,
} from '../agent-hooks/installation-status.js';
import { DSH_AGENT_ID } from '../agent-hooks/install-targets.js';

export interface AgentConnectionSources {
  hooks?: () => readonly HookTargetStatus[];
  dsh?: () => Pick<DshPluginStatus, 'profileStatuses'>;
}

/**
 * Agents whose Provon integration is installed for `projectId`. The task
 * runner only serves agents the user connected to the project: a hook target
 * bound through its installed hook config, or DeepSeek Harness through a
 * profile carrying the Provon plugin for the project.
 */
export function connectedAgentIds(
  projectId: string,
  sources: AgentConnectionSources = {},
): ReadonlySet<string> {
  const connected = new Set<string>();
  const hooks = (sources.hooks ?? hookInstallationStatuses)();
  for (const status of hooks) {
    const installations = [status, ...status.editions];
    if (
      installations.some(
        (entry) => hasInstalledHooks(entry) && entry.binding?.projectId === projectId,
      )
    ) {
      connected.add(status.agent);
    }
  }
  const dsh = (sources.dsh ?? dshPluginStatus)();
  if (
    dsh.profileStatuses.some(
      (profile) => profile.bundleInstalled && profile.projectId === projectId,
    )
  ) {
    connected.add(DSH_AGENT_ID);
  }
  return connected;
}
