export interface AgentOrganizationRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface AgentProfileConnection {
  readonly profile: string;
  readonly installed: boolean;
  readonly organizationId: string | null;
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
  readonly organizationId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
}

export interface AgentConnection {
  readonly agent: string;
  readonly presence: AgentPresence;
  readonly connectable: boolean;
  /** A Provon integration exists, independently of the agent app's presence. */
  readonly installed: boolean;
  readonly organizationId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
  readonly profile?: string | null;
  readonly profiles?: readonly AgentProfileConnection[];
  readonly edition?: string | null;
  readonly editions?: readonly AgentEditionConnection[];
}

export interface AgentConnectionsView {
  readonly agents: readonly AgentConnection[];
  readonly organization: AgentOrganizationRef | null;
  readonly workspaceError: string | null;
  readonly scanError: string | null;
  readonly signedOut: boolean;
}

export type AgentConnectionsActionResult =
  | { readonly ok: true; readonly view: AgentConnectionsView }
  | { readonly ok: false; readonly error: string };

/**
 * Operations shared by the app-owned Agents window, the hosted Workbench
 * onboarding Connect step, and Organization Settings → Agents. Connected
 * agents belong to an organization: embedded managers pass the organization
 * explicitly, and the Agents window follows the organization opened from the
 * main window.
 */
export interface AgentConnectionsBridge {
  getState(organizationRef?: string | null): Promise<AgentConnectionsActionResult>;
  connect(
    agents: string[],
    organizationRef: string,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<AgentConnectionsActionResult>;
  disconnect(
    agents: string[],
    organizationRef: string | null,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<AgentConnectionsActionResult>;
  onRefresh(listener: () => void): () => void;
}
