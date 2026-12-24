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
    projectRef: string | null;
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
 * The window follows the project shown in the main window; the Workbench must
 * name its project explicitly so navigation can never retarget a connection.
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
      let projectRef: string | null = null;
      if (requester === 'workbench') {
        const parsed = parseProjectRefPayload(payload);
        if (!parsed) return { ok: false, error: 'Could not read the requested project.' };
        projectRef = parsed.projectRef;
      }
      return run(() => actions.view({ requester, projectRef }));
    },
    connect: async ({ payload }) => {
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      const projectRef = action.projectRef;
      if (!projectRef) return { ok: false, error: 'Open a project to connect an agent.' };
      return run(() => actions.connect({ ...action, projectRef }));
    },
    disconnect: async ({ payload }) => {
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      return run(() => actions.disconnect(action));
    },
  };
}

function parseProjectRefPayload(payload: unknown): { projectRef: string | null } | null {
  if (payload === undefined || payload === null) return { projectRef: null };
  if (typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = (payload as { projectRef?: unknown }).projectRef;
  if (raw === undefined || raw === null) return { projectRef: null };
  if (typeof raw !== 'string') return null;
  const projectRef = raw.trim();
  if (!projectRef || projectRef.length > 200) return null;
  return { projectRef };
}

function parseAgentAction(payload: unknown): DisconnectAgentsInput | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as {
    agents?: unknown;
    projectRef?: unknown;
    profiles?: unknown;
    editions?: unknown;
  };
  const agents = parseAgentSelection(raw.agents);
  if (!agents) return null;
  let projectRef: string | null = null;
  if (typeof raw.projectRef === 'string') {
    const trimmed = raw.projectRef.trim();
    if (!trimmed || trimmed.length > 200) return null;
    projectRef = trimmed;
  } else if (raw.projectRef !== undefined && raw.projectRef !== null) {
    return null;
  }
  const profiles = parseAgentChoices(raw.profiles);
  const editions = parseAgentChoices(raw.editions);
  if (profiles === null || editions === null) return null;
  return {
    agents,
    projectRef,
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
