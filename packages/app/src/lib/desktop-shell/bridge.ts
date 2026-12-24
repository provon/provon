/**
 * Narrow preload bridges exposed only to the bundled desktop shell pages.
 *
 * Hosted Workbench pages never receive these interfaces; they use `DesktopHost`
 * from `$lib/desktop-host.ts`. Every local shell route gets only its own bridge
 * on its own preload, and the main process authorizes both the window and the
 * exact main-frame URL for every channel.
 */

export interface ShellProjectRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly organizationId: string;
  readonly organizationName: string | null;
}

export interface ShellAgentProfileConnection {
  readonly profile: string;
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
}

export type ShellAgentPresence = 'installed' | 'config-only' | 'not-found';

export interface ShellAgentEditionConnection {
  readonly edition: string;
  readonly label: string;
  readonly presence: ShellAgentPresence;
  readonly connectable: boolean;
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
}

export interface ShellAgentConnection {
  readonly agent: string;
  readonly presence: ShellAgentPresence;
  readonly connectable: boolean;
  /** A Provon integration exists, independently of the agent app's presence. */
  readonly installed: boolean;
  readonly projectId: string | null;
  readonly apiUrl: string | null;
  readonly configPath: string | null;
  readonly profile?: string | null;
  readonly profiles?: readonly ShellAgentProfileConnection[];
  readonly edition?: string | null;
  readonly editions?: readonly ShellAgentEditionConnection[];
}

export interface ShellAgentConnectionsView {
  readonly agents: readonly ShellAgentConnection[];
  readonly project: ShellProjectRef | null;
  readonly projects: readonly ShellProjectRef[];
  readonly workspaceError: string | null;
  readonly scanError: string | null;
  readonly signedOut: boolean;
}

export type ShellAgentActionResult =
  | { readonly ok: true; readonly view: ShellAgentConnectionsView }
  | { readonly ok: false; readonly error: string };

export interface AgentShellBridge {
  getState(): Promise<ShellAgentActionResult>;
  connect(
    agents: string[],
    projectRef: string,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<ShellAgentActionResult>;
  disconnect(
    agents: string[],
    projectRef: string | null,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ): Promise<ShellAgentActionResult>;
  onRefresh(listener: () => void): () => void;
}

export interface ShellRemoteOrigins {
  readonly workbench: string;
  readonly api: string;
}

export interface ShellSavedRemote {
  readonly workbenchUrl: string | null;
  readonly apiUrl: string | null;
}

export interface ShellRemoteSettingsState {
  readonly effective: ShellRemoteOrigins;
  readonly defaults: ShellRemoteOrigins;
  readonly saved: ShellSavedRemote;
  readonly overrides: {
    readonly workbench: 'cli' | 'env' | null;
    readonly api: 'cli' | 'env' | null;
  };
}

export type ShellRemoteSettingsResult =
  | { readonly ok: true; readonly applied: boolean }
  | { readonly ok: false; readonly error: string; readonly cancelled?: boolean };

export interface RemoteSettingsShellBridge {
  get(): Promise<
    | { readonly ok: true; readonly state: ShellRemoteSettingsState }
    | { readonly ok: false; readonly error: string }
  >;
  save(input: { workbenchUrl?: string; apiUrl?: string }): Promise<ShellRemoteSettingsResult>;
  reset(): Promise<ShellRemoteSettingsResult>;
  close(): Promise<{ readonly ok: boolean }>;
}

export interface ShellAuthStatus {
  readonly state: 'idle' | 'waiting' | 'error';
  readonly provider?: string;
  readonly message?: string;
}

export interface AuthShellBridge {
  getState(): Promise<ShellAuthStatus>;
  retry(): Promise<unknown>;
  back(): Promise<unknown>;
  copyLink(): Promise<{ readonly ok: boolean }>;
  onStatus(listener: (status: ShellAuthStatus) => void): () => void;
}

export interface UpdateDialogViewData {
  readonly revision: number;
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: readonly string[];
  readonly cancelId: number;
  readonly closeLabel: string;
  readonly technicalDetails: string;
  readonly technicalDetailsLabel: string;
}

export interface UpdateDialogShellBridge {
  status(): Promise<UpdateDialogViewData | null>;
  respond(revision: number, index: number): Promise<unknown>;
  subscribe(listener: (view: UpdateDialogViewData | null) => void): () => void;
}

export interface DesktopShellBridgeMap {
  provonShellAgents: AgentShellBridge;
  provonShellRemote: RemoteSettingsShellBridge;
  provonShellAuth: AuthShellBridge;
  provonShellUpdate: UpdateDialogShellBridge;
}

export function normalizeShellAuthStatus(value: unknown): ShellAuthStatus {
  if (!value || typeof value !== 'object') return { state: 'waiting' };
  const candidate = value as { state?: unknown; provider?: unknown; message?: unknown };
  const state =
    candidate.state === 'idle' || candidate.state === 'waiting' || candidate.state === 'error'
      ? candidate.state
      : 'waiting';
  return {
    state,
    ...(typeof candidate.provider === 'string' && candidate.provider
      ? { provider: candidate.provider }
      : {}),
    ...(typeof candidate.message === 'string' && candidate.message
      ? { message: candidate.message }
      : {}),
  };
}

export function desktopShellBridge<K extends keyof DesktopShellBridgeMap>(
  key: K,
): DesktopShellBridgeMap[K] {
  if (typeof window === 'undefined') {
    throw new Error(`${key} is only available inside the Provon desktop shell.`);
  }
  const bridge = (window as unknown as Record<string, unknown>)[key];
  if (!bridge || typeof bridge !== 'object') {
    throw new Error(`${key} is unavailable on this desktop page.`);
  }
  return bridge as DesktopShellBridgeMap[K];
}
