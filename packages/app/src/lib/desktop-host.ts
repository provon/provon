/**
 * Optional bridge injected by a desktop host through its preload script.
 *
 * The Workbench stays host-neutral: browser deployments never define
 * `window.provonDesktop`, so desktop-only controls simply do not render. Any
 * host that embeds the Workbench can expose this narrow interface to delegate
 * machine-local actions (for example managing coding-agent hooks) back to the
 * host process.
 */
export interface DesktopAgentConnection {
  agent: string;
  projectId: string | null;
}

export interface DesktopProviderSignInOptions {
  email?: string;
  providerName?: string;
}

export interface DesktopHost {
  readonly platform: string;
  openAgentManager(): Promise<void> | void;
  /**
   * Agents whose Provon integration is currently installed on this computer,
   * read from the local hook and plugin configuration.
   */
  agentConnections?(): Promise<DesktopAgentConnection[]>;
  /** Subscribes to local agent connection changes; returns an unsubscribe callback. */
  onAgentConnectionsChanged?(listener: (connections: DesktopAgentConnection[]) => void): () => void;
  signInWithProvider?(
    providerId: string,
    callbackUrl?: string,
    options?: DesktopProviderSignInOptions,
  ): Promise<void> | void;
  /** Opens the browser connection flow for a sign-in provider on this account. */
  connectProvider?(providerId: string): Promise<void> | void;
  /**
   * Lets the desktop host confirm and clean up machine-local agent
   * connections before the web session is signed out. Returns false when the
   * user cancels; hosts that do not expose it keep the web-only behavior.
   */
  prepareSignOut?(): Promise<boolean> | boolean;
}

interface DesktopHostWindow {
  provonDesktop?: {
    platform?: unknown;
    openAgentManager?: unknown;
    agentConnections?: unknown;
    onAgentConnectionsChanged?: unknown;
    signInWithProvider?: unknown;
    connectProvider?: unknown;
    prepareSignOut?: unknown;
  };
}

export function desktopHostFrom(value: unknown): DesktopHost | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as {
    platform?: unknown;
    openAgentManager?: unknown;
    agentConnections?: unknown;
    onAgentConnectionsChanged?: unknown;
    signInWithProvider?: unknown;
    connectProvider?: unknown;
    prepareSignOut?: unknown;
  };
  if (typeof candidate.openAgentManager !== 'function') return null;
  const openAgentManager = candidate.openAgentManager as () => unknown;
  const agentConnections =
    typeof candidate.agentConnections === 'function'
      ? (candidate.agentConnections as () => unknown)
      : undefined;
  const onAgentConnectionsChanged =
    typeof candidate.onAgentConnectionsChanged === 'function'
      ? (candidate.onAgentConnectionsChanged as (
          listener: (connections: unknown) => void,
        ) => unknown)
      : undefined;
  const signInWithProvider =
    typeof candidate.signInWithProvider === 'function'
      ? (candidate.signInWithProvider as (
          providerId: string,
          callbackUrl?: string,
          options?: DesktopProviderSignInOptions,
        ) => unknown)
      : undefined;
  const connectProvider =
    typeof candidate.connectProvider === 'function'
      ? (candidate.connectProvider as (providerId: string) => unknown)
      : undefined;
  const prepareSignOut =
    typeof candidate.prepareSignOut === 'function'
      ? (candidate.prepareSignOut as () => unknown)
      : undefined;
  return {
    platform:
      typeof candidate.platform === 'string' && candidate.platform ? candidate.platform : 'desktop',
    openAgentManager: () => {
      const result = openAgentManager();
      return result instanceof Promise ? result.then(() => undefined) : undefined;
    },
    ...(agentConnections
      ? {
          agentConnections: async () => normalizeAgentConnections(await agentConnections()),
        }
      : {}),
    ...(onAgentConnectionsChanged
      ? {
          onAgentConnectionsChanged: (listener) => {
            const unsubscribe = onAgentConnectionsChanged((connections) =>
              listener(normalizeAgentConnections(connections)),
            );
            return typeof unsubscribe === 'function' ? (unsubscribe as () => void) : () => {};
          },
        }
      : {}),
    ...(signInWithProvider
      ? {
          signInWithProvider: (
            providerId: string,
            callbackUrl?: string,
            options?: DesktopProviderSignInOptions,
          ) => {
            const result =
              options === undefined
                ? signInWithProvider(providerId, callbackUrl)
                : signInWithProvider(providerId, callbackUrl, options);
            return result instanceof Promise ? result.then(() => undefined) : undefined;
          },
        }
      : {}),
    ...(connectProvider
      ? {
          connectProvider: (providerId: string) => {
            const result = connectProvider(providerId);
            return result instanceof Promise ? result.then(() => undefined) : undefined;
          },
        }
      : {}),
    ...(prepareSignOut
      ? {
          prepareSignOut: () => {
            const result = prepareSignOut();
            return result instanceof Promise
              ? result.then((value) => value !== false)
              : result !== false;
          },
        }
      : {}),
  };
}

function normalizeAgentConnections(value: unknown): DesktopAgentConnection[] {
  if (!Array.isArray(value)) return [];
  const connections: DesktopAgentConnection[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { agent?: unknown; projectId?: unknown };
    if (typeof record.agent !== 'string') continue;
    const agent = record.agent.trim();
    if (!agent || seen.has(agent)) continue;
    seen.add(agent);
    connections.push({
      agent,
      projectId: typeof record.projectId === 'string' && record.projectId ? record.projectId : null,
    });
  }
  return connections;
}

export function getDesktopHost(): DesktopHost | null {
  if (typeof window === 'undefined') return null;
  return desktopHostFrom((window as unknown as DesktopHostWindow).provonDesktop);
}
