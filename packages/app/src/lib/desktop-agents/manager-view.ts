import { desktopAgentDefinition } from './catalog';
import type { AgentConnection, AgentConnectionsView, AgentOrganizationRef } from './connections';

export type AgentManagerMessage = { tone: 'info' | 'ok' | 'error'; text: string };

export interface AgentManagerChoices {
  readonly profiles: Readonly<Record<string, string>>;
  readonly editions: Readonly<Record<string, string>>;
}

export interface AgentStatusPresentation {
  readonly text: string;
  readonly tone: 'ok' | 'off' | 'missing';
  readonly icon: 'connected' | 'circle' | 'circle-dot' | 'circle-alert';
  readonly title: string;
}

export interface OrganizationBannerPresentation {
  readonly text: string;
  readonly tone: 'organization' | 'muted';
  readonly icon: 'building' | 'circle-alert';
  readonly title: string;
}

export interface AgentRowPresentation {
  readonly id: string;
  readonly name: string;
  readonly meta: string | null;
  readonly iconUrl: string | null;
  readonly unavailable: boolean;
  readonly checkboxDisabled: boolean;
  readonly profile: string | null;
  readonly profiles: readonly string[] | null;
  readonly edition: string | null;
  readonly editions: readonly { readonly id: string; readonly label: string }[] | null;
  readonly status: AgentStatusPresentation;
}

export function agentLabel(agentId: string): string {
  return desktopAgentDefinition(agentId).label;
}

export function agentDetail(agentId: string): string | null {
  return desktopAgentDefinition(agentId).detail;
}

export function agentIconUrl(agentId: string): string | null {
  return desktopAgentDefinition(agentId).icon;
}

export function organizationDisplayLabel(
  organization: AgentOrganizationRef | null | undefined,
): string {
  return organization?.name ?? '';
}

export function selectedProfileName(
  agent: AgentConnection,
  profiles: Readonly<Record<string, string>>,
): string | null {
  if (!agent.profiles || agent.profiles.length === 0) return null;
  const chosen = profiles[agent.agent] || agent.profile;
  if (chosen && agent.profiles.some((entry) => entry.profile === chosen)) return chosen;
  return agent.profiles[0]?.profile ?? null;
}

export function selectedEditionId(
  agent: AgentConnection,
  editions: Readonly<Record<string, string>>,
): string | null {
  const hasEdition = (id: string | null | undefined): id is string =>
    Boolean(id && agent.editions?.some((entry) => entry.edition === id));
  const chosen = editions[agent.agent];
  if (hasEdition(chosen)) return chosen;
  return hasEdition(agent.edition) ? agent.edition : null;
}

function requiresEdition(agent: AgentConnection): boolean {
  return Boolean(agent.editions?.length && !agent.edition);
}

/** Projects the selected edition's or profile's independent connection onto one row. */
export function effectiveAgentConnection(
  agent: AgentConnection,
  choices: AgentManagerChoices,
): AgentConnection {
  if (agent.editions?.length) {
    const edition = selectedEditionId(agent, choices.editions);
    const entry = agent.editions.find((candidate) => candidate.edition === edition);
    if (!entry) {
      return {
        ...agent,
        edition: null,
        installed: false,
        connectable: false,
        organizationId: null,
        apiUrl: null,
        configPath: null,
      };
    }
    const { label: _label, ...connection } = entry;
    return { ...agent, ...connection };
  }
  if (!agent.profiles || agent.profiles.length === 0) return agent;
  const profile = selectedProfileName(agent, choices.profiles);
  const entry =
    agent.profiles.find((candidate) => candidate.profile === profile) ?? agent.profiles[0];
  if (!entry) return agent;
  return {
    ...agent,
    profile: entry.profile,
    installed: entry.installed,
    organizationId: entry.organizationId,
    apiUrl: entry.apiUrl,
    configPath: entry.configPath || agent.configPath,
  };
}

/** Prioritize integrations users can manage, then installed hosts and remaining evidence. */
export function sortedAgentConnections(
  agents: readonly AgentConnection[],
  choices: AgentManagerChoices,
): AgentConnection[] {
  return agents
    .map((agent, index) => ({ agent: effectiveAgentConnection(agent, choices), index }))
    .sort((left, right) => {
      const rank = (entry: AgentConnection): number => {
        if (entry.installed && entry.organizationId) return 0;
        if (entry.installed || entry.editions?.some((edition) => edition.installed)) return 1;
        if (entry.presence === 'installed') return 2;
        if (entry.presence === 'config-only') return 3;
        return 4;
      };
      return rank(left.agent) - rank(right.agent) || left.index - right.index;
    })
    .map((entry) => entry.agent);
}

export function agentStatusPresentation(
  effectiveAgent: AgentConnection,
  view: AgentConnectionsView,
): AgentStatusPresentation {
  const label = agentLabel(effectiveAgent.agent);
  if (requiresEdition(effectiveAgent)) {
    return {
      text: 'Edition required',
      tone: 'off',
      icon: 'circle-alert',
      title: `Choose which ${label} edition to connect or disconnect.`,
    };
  }
  if (effectiveAgent.installed && effectiveAgent.presence !== 'installed') {
    const binding = effectiveAgent.organizationId
      ? ` connected to organization ${effectiveAgent.organizationId}`
      : '';
    return {
      text: 'Integration remains · agent not found',
      tone: 'off',
      icon: 'circle-alert',
      title: `${label} was not found, but its Provon integration${binding} can still be disconnected.`,
    };
  }
  if (effectiveAgent.installed && effectiveAgent.organizationId) {
    if (!view.organization || effectiveAgent.organizationId === view.organization.id) {
      return {
        text: 'Connected',
        tone: 'ok',
        icon: 'connected',
        title: view.organization
          ? `Connected to ${organizationDisplayLabel(view.organization)}`
          : `Organization ${effectiveAgent.organizationId}`,
      };
    }
    return {
      text: 'Connected to another organization',
      tone: 'ok',
      icon: 'connected',
      title: `Organization ${effectiveAgent.organizationId}`,
    };
  }
  if (effectiveAgent.installed) {
    return {
      text: 'Installed · organization unknown',
      tone: 'off',
      icon: 'circle-dot',
      title: 'Installed, but the organization target could not be read.',
    };
  }
  if (effectiveAgent.presence === 'not-found') {
    return {
      text: 'Not found',
      tone: 'missing',
      icon: 'circle',
      title: `Install ${label}, then refresh.`,
    };
  }
  if (effectiveAgent.presence === 'config-only') {
    return {
      text: 'Configuration only',
      tone: 'off',
      icon: 'circle-dot',
      title: `Found configuration for ${label}, but could not verify an installation.`,
    };
  }
  if (effectiveAgent.agent === 'deepseek-harness' && effectiveAgent.profiles?.length === 0) {
    return {
      text: 'Profile required',
      tone: 'off',
      icon: 'circle-alert',
      title: 'Open DeepSeek Harness once to create a profile, then refresh.',
    };
  }
  if (!effectiveAgent.connectable) {
    return {
      text: 'Found · cannot connect',
      tone: 'off',
      icon: 'circle-alert',
      title: `${label} was found, but this installation cannot be connected by Provon.`,
    };
  }
  return {
    text: 'Not connected',
    tone: 'off',
    icon: 'circle',
    title: `Select ${label} to connect it.`,
  };
}

export function agentRowPresentations(
  view: AgentConnectionsView | null,
  choices: AgentManagerChoices,
  locked: boolean,
): AgentRowPresentation[] {
  if (!view) return [];
  return sortedAgentConnections(view.agents, choices).map((effective) => {
    const detail = agentDetail(effective.agent);
    const edition = effective.edition ?? null;
    const editionLabel = effective.editions?.find((option) => option.edition === edition)?.label;
    const showEditionPicker = (effective.editions?.length ?? 0) > 1 || requiresEdition(effective);
    const meta = [detail, !showEditionPicker && editionLabel, effective.configPath]
      .filter(Boolean)
      .join(' · ');
    return {
      id: effective.agent,
      name: agentLabel(effective.agent),
      meta: meta || null,
      iconUrl: agentIconUrl(effective.agent),
      unavailable:
        effective.presence === 'not-found' && !effective.installed && !requiresEdition(effective),
      checkboxDisabled: !canSelectAgent(view, effective, locked),
      profile:
        effective.profiles && effective.profiles.length > 0 ? (effective.profile ?? null) : null,
      profiles:
        effective.profiles && effective.profiles.length > 1
          ? effective.profiles.map((entry) => entry.profile)
          : null,
      edition,
      editions: showEditionPicker
        ? (effective.editions ?? []).map((option) => ({
            id: option.edition,
            label: option.installed ? `${option.label} (Provon installed)` : option.label,
          }))
        : null,
      status: agentStatusPresentation(effective, view),
    };
  });
}

export function organizationBannerPresentation(
  view: AgentConnectionsView | null,
  failed: boolean,
): OrganizationBannerPresentation | null {
  if (!view && failed) return null;
  if (view?.organization) {
    const label = organizationDisplayLabel(view.organization);
    return { text: label, tone: 'organization', icon: 'building', title: label };
  }
  if (view?.signedOut) {
    return {
      text: 'Sign in to Provon',
      tone: 'muted',
      icon: 'circle-alert',
      title: 'Sign in to Provon',
    };
  }
  if (view?.workspaceError) {
    return {
      text: view.workspaceError,
      tone: 'muted',
      icon: 'circle-alert',
      title: view.workspaceError,
    };
  }
  return {
    text: 'Open an organization to manage agents',
    tone: 'muted',
    icon: 'building',
    title: 'Open an organization to manage agents',
  };
}

export function canManageOrganizationAgents(view: AgentConnectionsView | null): boolean {
  return Boolean(view && view.organization && !view.signedOut && !view.workspaceError);
}

export function canSelectAgent(
  view: AgentConnectionsView | null,
  effectiveAgent: AgentConnection,
  locked: boolean,
): boolean {
  if (locked || requiresEdition(effectiveAgent)) return false;
  return (
    effectiveAgent.installed || (effectiveAgent.connectable && canManageOrganizationAgents(view))
  );
}

export function agentManagerHint(
  view: AgentConnectionsView | null,
  choices: AgentManagerChoices,
  selectionPrompt = true,
): string {
  if (!view) return '';
  const agents = view.agents.map((agent) => effectiveAgentConnection(agent, choices));
  const connected = agents.some(
    (agent) => agent.installed || agent.editions?.some((edition) => edition.installed),
  );
  if (view.signedOut) {
    return connected ? 'Sign in to connect more agents.' : 'Sign in to Provon, then refresh.';
  }
  if (view.workspaceError) return 'Refresh to try again.';
  if (!view.organization) {
    return connected
      ? 'Open an organization in Provon to connect an agent.'
      : 'Open an organization in Provon, then refresh.';
  }
  if (agents.some((agent) => canSelectAgent(view, agent, false))) {
    return selectionPrompt ? 'Select an agent to connect or disconnect.' : '';
  }
  if (agents.some(requiresEdition)) return 'Choose an edition to manage an agent.';
  return '';
}

export function agentSelectionSummary(count: number): string {
  return count > 0 ? `${count} selected` : '';
}

export function selectedAgentIds(
  view: AgentConnectionsView | null,
  selected: Iterable<string>,
  choices: AgentManagerChoices,
): { connectable: string[]; disconnectable: string[] } {
  const connectable: string[] = [];
  const disconnectable: string[] = [];
  const canConnect = canManageOrganizationAgents(view);
  for (const id of selected) {
    const base = view?.agents.find((candidate) => candidate.agent === id);
    if (!base) continue;
    const entry = effectiveAgentConnection(base, choices);
    if (requiresEdition(entry)) continue;
    if (canConnect && entry.connectable) connectable.push(id);
    if (entry.installed) disconnectable.push(id);
  }
  return { connectable, disconnectable };
}

export function agentActionChoices(
  view: AgentConnectionsView | null,
  agentIds: readonly string[],
  choices: AgentManagerChoices,
): { profiles: Record<string, string>; editions: Record<string, string> } {
  const profiles: Record<string, string> = {};
  const editions: Record<string, string> = {};
  for (const id of agentIds) {
    const entry = view?.agents.find((candidate) => candidate.agent === id);
    if (!entry) continue;
    const profile = selectedProfileName(entry, choices.profiles);
    const edition = selectedEditionId(entry, choices.editions);
    if (profile) profiles[id] = profile;
    if (edition) editions[id] = edition;
  }
  return { profiles, editions };
}

/** Never carry a checked row to a different organization, edition or profile. */
export function reconcileAgentManagerState(
  previous: AgentConnectionsView | null,
  selected: Iterable<string>,
  choices: AgentManagerChoices,
  view: AgentConnectionsView,
): {
  selected: string[];
  choices: AgentManagerChoices;
  organizationChanged: boolean;
} {
  const organizationChanged =
    (view.organization?.id ?? null) !== (previous?.organization?.id ?? null);
  const profiles: Record<string, string> = {};
  const editions: Record<string, string> = {};
  const currentById = new Map(view.agents.map((agent) => [agent.agent, agent]));
  const previousById = new Map(previous?.agents.map((agent) => [agent.agent, agent]));
  for (const [id, profile] of Object.entries(choices.profiles)) {
    if (currentById.get(id)?.profiles?.some((option) => option.profile === profile)) {
      profiles[id] = profile;
    }
  }
  for (const [id, edition] of Object.entries(choices.editions)) {
    if (currentById.get(id)?.editions?.some((option) => option.edition === edition)) {
      editions[id] = edition;
    }
  }
  const nextChoices = { profiles, editions };
  const nextSelected = organizationChanged
    ? []
    : [...selected].filter((id) => {
        const oldBase = previousById.get(id);
        const base = currentById.get(id);
        if (!oldBase || !base) return false;
        const oldEntry = effectiveAgentConnection(oldBase, choices);
        const entry = effectiveAgentConnection(base, nextChoices);
        return (
          oldEntry.edition === entry.edition &&
          oldEntry.profile === entry.profile &&
          canSelectAgent(view, entry, false)
        );
      });
  return { selected: nextSelected, choices: nextChoices, organizationChanged };
}
