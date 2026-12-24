export interface AgentProjectRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly organizationId: string;
  readonly organizationName: string | null;
}

export interface AgentProfileConnection {
  readonly profile: string;
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
}

export type AgentPresence = 'installed' | 'config-only' | 'not-found';

export interface AgentEditionConnection {
  readonly edition: string;
  readonly label: string;
  readonly presence: AgentPresence;
  readonly connectable: boolean;
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
}

export interface AgentConnection {
  readonly agent: string;
  readonly presence: AgentPresence;
  readonly connectable: boolean;
  /** A Provon integration exists, independently of the agent app's presence. */
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
  readonly profile?: string | null;
  readonly profiles?: readonly AgentProfileConnection[];
  readonly edition?: string | null;
  readonly editions?: readonly AgentEditionConnection[];
}

export interface AgentConnectionsView {
  readonly agents: readonly AgentConnection[];
  readonly project: AgentProjectRef | null;
  readonly projects: readonly AgentProjectRef[];
  readonly workspaceError: string | null;
  readonly scanError: string | null;
  readonly signedOut: boolean;
}

export type AgentConnectionsActionResult =
  | { readonly ok: true; readonly view: AgentConnectionsView }
  | { readonly ok: false; readonly error: string };

/**
 * Operations shared by the app-owned Agents window and the hosted Workbench
 * onboarding Connect step. The window follows the project shown in the main
 * window (`getState()` omits `projectRef`); embedded managers pass explicit
 * project refs and never infer them from navigation.
 */
export interface AgentConnectionsBridge {
  getState(projectRef?: string | null): Promise<AgentConnectionsActionResult>;
  connect(
    agents: string[],
    projectRef: string,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<AgentConnectionsActionResult>;
  disconnect(
    agents: string[],
    projectRef: string | null,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<AgentConnectionsActionResult>;
  onRefresh(listener: () => void): () => void;
}
