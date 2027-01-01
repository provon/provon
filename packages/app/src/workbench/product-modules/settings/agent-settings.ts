import { AGENT_CATALOG, type AgentCatalogEntry } from '@provon/agent-catalog';
import type { ConnectedAgentDevice } from '@provon/api/workbench/api-types';
import {
  formatTaskRunnerLaunchArguments,
  type TaskRunnerLaunchProfile,
  type TaskRunnerView,
} from '@provon/tasks/tasks';
import type { OrganizationAgentProviders } from '$lib/api/organizations';
import { organizationSettingsHref } from './settings-route';

export const agentProviders: readonly AgentCatalogEntry[] = AGENT_CATALOG;

export function agentProviderLabel(provider: { label: string; detail?: string | null }): string {
  return provider.detail ? `${provider.label} ${provider.detail}` : provider.label;
}

export function findAgentProvider(id: string | null): AgentCatalogEntry | undefined {
  return agentProviders.find((provider) => provider.id === id);
}

export function agentSettingsHref(
  organizationSlug: string,
  section: 'providers' | 'devices',
  provider?: string,
): string {
  const href = organizationSettingsHref(organizationSlug, section);
  return provider ? `${href}?${new URLSearchParams({ provider })}` : href;
}

export function providerDevices(
  devices: readonly ConnectedAgentDevice[],
  provider: string,
): ConnectedAgentDevice[] {
  return devices.filter((device) => device.agents.includes(provider));
}

export function connectAgentCommand(provider: AgentCatalogEntry, organizationId: string): string {
  const org = quoteShellArgument(organizationId);
  return provider.integration === 'plugin'
    ? `provon --org ${org} plugin install ${provider.target}`
    : `provon --org ${org} hook install --agent ${provider.id}`;
}

export function agentCliLoginCommand(apiOrigin: string): string {
  return `PROVON_API_URL=${quoteShellArgument(apiOrigin)} provon auth login`;
}

function quoteShellArgument(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export interface AgentDeviceAgent {
  id: string;
  connections: ConnectedAgentDevice[];
  runners: TaskRunnerView[];
}

export interface AgentDevice {
  id: string;
  name: string;
  local: boolean;
  online: boolean;
  lastSeenAt: number;
  lastUsedAt: number | null;
  connections: ConnectedAgentDevice[];
  runners: TaskRunnerView[];
  agents: AgentDeviceAgent[];
}

/** Groups desktop credentials and runner registrations by their physical device id. */
export function agentDevices(
  connections: readonly ConnectedAgentDevice[] | null,
  runners: readonly TaskRunnerView[],
  providerId: string | null,
  localDeviceId: string | null,
): AgentDevice[] {
  const devices = new Map<string, Omit<AgentDevice, 'agents'>>();
  const ensureDevice = (id: string, name: string) => {
    let device = devices.get(id);
    if (!device) {
      device = {
        id,
        name,
        local: id === localDeviceId,
        online: false,
        lastSeenAt: 0,
        lastUsedAt: null,
        connections: [],
        runners: [],
      };
      devices.set(id, device);
    }
    return device;
  };

  for (const connection of connections ?? []) {
    const device = ensureDevice(connection.deviceId, connection.deviceName);
    device.connections.push(connection);
    if (
      connection.lastUsedAt !== null &&
      (device.lastUsedAt === null || connection.lastUsedAt > device.lastUsedAt)
    ) {
      device.lastUsedAt = connection.lastUsedAt;
    }
  }
  for (const runner of [...runners].sort((left, right) => right.last_seen_at - left.last_seen_at)) {
    const device = ensureDevice(runner.device_id, runner.device_name);
    if (device.runners.length === 0) device.name = runner.device_name;
    device.runners.push(runner);
    device.online ||= runner.online;
    device.lastSeenAt = Math.max(device.lastSeenAt, runner.last_seen_at);
  }

  return [...devices.values()]
    .map((device) => {
      const byAgent = new Map<string, AgentDeviceAgent>();
      const ensureAgent = (id: string) => {
        let agent = byAgent.get(id);
        if (!agent) {
          agent = { id, connections: [], runners: [] };
          byAgent.set(id, agent);
        }
        return agent;
      };
      for (const connection of device.connections) {
        for (const id of connection.agents) ensureAgent(id).connections.push(connection);
      }
      for (const runner of device.runners) ensureAgent(runner.agent).runners.push(runner);
      const agents = [...byAgent.values()].sort(
        (left, right) => agentOrder(left.id) - agentOrder(right.id),
      );
      return { ...device, agents };
    })
    .filter((device) => !providerId || device.agents.some((agent) => agent.id === providerId))
    .sort(
      (left, right) =>
        Number(right.local) - Number(left.local) ||
        Number(right.online) - Number(left.online) ||
        Math.max(right.lastSeenAt, right.lastUsedAt ?? 0) -
          Math.max(left.lastSeenAt, left.lastUsedAt ?? 0) ||
        left.name.localeCompare(right.name),
    );
}

function agentOrder(id: string): number {
  const index = agentProviders.findIndex((provider) => provider.id === id);
  return index === -1 ? agentProviders.length : index;
}

export function localStartableAgents(input: {
  connections: readonly ConnectedAgentDevice[] | null;
  runners: readonly TaskRunnerView[];
  localDeviceId: string | null;
  locallyConnectedAgents?: readonly string[];
  disabledProviders?: readonly string[];
}): string[] {
  const connected = new Set(input.locallyConnectedAgents ?? []);
  for (const device of input.connections ?? []) {
    if (device.deviceId !== input.localDeviceId) continue;
    for (const agent of device.agents) connected.add(agent);
  }
  return [...connected]
    .filter((agent) => {
      if (!findAgentProvider(agent)?.launch) return false;
      if (input.disabledProviders?.includes(agent)) return false;
      return !input.runners.some(
        (runner) =>
          runner.device_id === input.localDeviceId && runner.agent === agent && runner.online,
      );
    })
    .sort((left, right) => agentOrder(left) - agentOrder(right));
}

export function hasActiveRunnerChecks(runners: readonly TaskRunnerView[]): boolean {
  return runners.some(
    (runner) =>
      runner.latest_check !== null &&
      runner.online &&
      (runner.latest_check.status === 'pending' || runner.latest_check.status === 'running'),
  );
}

export function modelSourceLabel(source: 'probe' | 'fallback'): string {
  return source === 'probe' ? 'Reported by agent' : 'Built-in fallback';
}

export function launchProfileDraft(profile: TaskRunnerLaunchProfile): {
  command: string;
  argumentsText: string;
} {
  return {
    command: profile.command ?? '',
    argumentsText: formatTaskRunnerLaunchArguments(profile.arguments),
  };
}

export function agentProviderStatus(
  provider: AgentCatalogEntry,
  devices: readonly ConnectedAgentDevice[] | null,
  inventory: OrganizationAgentProviders | null,
) {
  const connections = devices === null ? null : providerDevices(devices, provider.id);
  const runners = inventory?.runners.filter((runner) => runner.agent === provider.id) ?? [];
  const online = runners.filter((runner) => runner.online);
  const enabled =
    provider.launch && inventory ? !inventory.disabledProviders.includes(provider.id) : null;
  return {
    connections,
    runners,
    online,
    enabled,
    configured: Boolean(connections?.length || runners.length),
    active: Boolean(connections?.length || online.length),
    dispatchPaused: enabled === false,
  };
}
