import type {
  AgentConnectionsView,
  ConnectAgentsInput,
  DisconnectAgentsInput,
} from './agent-connections.js';

export type AgentConnectionsRequester = 'agents-window' | 'workbench';

export type AgentConnectionsResult =
  | { ok: true; view: AgentConnectionsView }
  | { ok: false; error: string };

export interface AgentConnectionsActions {
  view(input: {
    requester: AgentConnectionsRequester;
    organizationRef: string | null;
  }): Promise<AgentConnectionsView>;
  connect(input: ConnectAgentsInput): Promise<AgentConnectionsView>;
  disconnect(input: DisconnectAgentsInput): Promise<AgentConnectionsView>;
}

export interface AgentConnectionsRequest {
  requester: AgentConnectionsRequester;
  payload: unknown;
}

export interface AgentConnectionsIpc {
  get(request: AgentConnectionsRequest): Promise<AgentConnectionsResult>;
  connect(request: AgentConnectionsRequest): Promise<AgentConnectionsResult>;
  disconnect(request: AgentConnectionsRequest): Promise<AgentConnectionsResult>;
}

/**
 * Shared request validation for the Agents window and the hosted Workbench.
 * Connected agents belong to an organization: the Workbench names its
 * organization explicitly and the window follows the organization supplied by
 * the main window so navigation can never retarget a connection.
 */
export function createAgentConnectionsIpc(actions: AgentConnectionsActions): AgentConnectionsIpc {
  const run = async (
    action: () => Promise<AgentConnectionsView>,
  ): Promise<AgentConnectionsResult> => {
    try {
      return { ok: true, view: await action() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  return {
    get: async ({ requester, payload }) => {
      let organizationRef: string | null = null;
      if (requester === 'workbench') {
        const parsed = parseOrganizationRefPayload(payload);
        if (!parsed) return { ok: false, error: 'Could not read the requested organization.' };
        organizationRef = parsed.organizationRef;
      }
      return run(() => actions.view({ requester, organizationRef }));
    },
    connect: async ({ payload }) => {
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      const organizationRef = action.organizationRef;
      if (!organizationRef) {
        return { ok: false, error: 'Choose an organization to connect an agent.' };
      }
      return run(() => actions.connect({ ...action, organizationRef }));
    },
    disconnect: async ({ payload }) => {
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      return run(() => actions.disconnect(action));
    },
  };
}

function parseOrganizationRefPayload(payload: unknown): { organizationRef: string | null } | null {
  if (payload === undefined || payload === null) return { organizationRef: null };
  if (typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = (payload as { organizationRef?: unknown }).organizationRef;
  if (raw === undefined || raw === null) return { organizationRef: null };
  if (typeof raw !== 'string') return null;
  const organizationRef = raw.trim();
  if (!organizationRef || organizationRef.length > 200) return null;
  return { organizationRef };
}

function parseAgentAction(payload: unknown): DisconnectAgentsInput | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as {
    agents?: unknown;
    organizationRef?: unknown;
    profiles?: unknown;
    editions?: unknown;
  };
  const agents = parseAgentSelection(raw.agents);
  if (!agents) return null;
  let organizationRef: string | null = null;
  if (typeof raw.organizationRef === 'string') {
    const trimmed = raw.organizationRef.trim();
    if (!trimmed || trimmed.length > 200) return null;
    organizationRef = trimmed;
  } else if (raw.organizationRef !== undefined && raw.organizationRef !== null) {
    return null;
  }
  const profiles = parseAgentChoices(raw.profiles);
  const editions = parseAgentChoices(raw.editions);
  if (profiles === null || editions === null) return null;
  return {
    agents,
    organizationRef,
    ...(profiles ? { profiles } : {}),
    ...(editions ? { editions } : {}),
  };
}

function parseAgentChoices(raw: unknown): Record<string, string> | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const choices: [string, string][] = [];
  for (const [agent, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!agent.trim() || agent.length > 64 || typeof value !== 'string') return null;
    const choice = value.trim();
    if (!choice || choice.length > 100) return null;
    choices.push([agent, choice]);
  }
  return choices.length > 0 ? Object.fromEntries(choices) : undefined;
}

function parseAgentSelection(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) return null;
  const agents = raw
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const unique = [...new Set(agents)];
  return unique.length > 0 ? unique : null;
}
