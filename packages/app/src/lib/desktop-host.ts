import type {
  AgentConnectionsActionResult,
  AgentConnectionsBridge,
  AgentConnectionsView,
} from './desktop-agents/connections';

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
  organizationId: string | null;
}

export interface DesktopProviderSignInOptions {
  email?: string;
  providerName?: string;
}

export interface DesktopTaskRunnerDevice {
  deviceId: string | null;
  deviceName: string | null;
}

export type DesktopUpdatePhase =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export type DesktopUpdateFailureKind =
  | 'unavailable'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'fullscreen-timeout';

/** Semantic update state from the desktop host; it never selects artifacts or authorizes installation. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdatePhase;
  readonly version?: string;
  readonly percent?: number;
  readonly failure?: DesktopUpdateFailureKind;
}

/** Update controls injected by the desktop host; actions open host-owned update cards. */
export interface DesktopUpdateBridge {
  status(): Promise<DesktopUpdatePresentation>;
  open(): Promise<void>;
  subscribe(listener: (presentation: DesktopUpdatePresentation) => void): () => void;
}

export interface DesktopHost {
  readonly platform: string;
  openAgentManager(organizationId?: string): Promise<void> | void;
  /** Reads the CLI-owned device identity and controls the local task runner. */
  taskRunner?: {
    device(): Promise<DesktopTaskRunnerDevice>;
    start(): Promise<void>;
    stop?(): Promise<void>;
  };
  /** Opens a native folder picker on this computer and returns the chosen paths. */
  sourceFolders?: {
    pick(): Promise<string[]>;
  };
  /**
   * Agents whose Provon integration is currently installed on this computer,
   * read from the local hook and plugin configuration.
   */
  agentConnections?(): Promise<DesktopAgentConnection[]>;
  /** Subscribes to local agent connection changes; returns an unsubscribe callback. */
  onAgentConnectionsChanged?(listener: (connections: DesktopAgentConnection[]) => void): () => void;
  /**
   * Manages local agent connections with an explicit organization scope.
   * Hosted Workbench pages embed the agent list with this bridge; the main
   * process authorizes the exact Workbench main frame and re-validates every
   * payload.
   */
  agentManager?: AgentConnectionsBridge;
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
  /** Optional desktop update indicator bridge. */
  updates?: DesktopUpdateBridge;
}

interface DesktopHostWindow {
  provonDesktop?: {
    platform?: unknown;
    openAgentManager?: unknown;
    agentConnections?: unknown;
    onAgentConnectionsChanged?: unknown;
    agentManager?: unknown;
    taskRunner?: unknown;
    sourceFolders?: unknown;
    signInWithProvider?: unknown;
    connectProvider?: unknown;
    prepareSignOut?: unknown;
    updates?: unknown;
  };
}

export function desktopHostFrom(value: unknown): DesktopHost | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as {
    platform?: unknown;
    openAgentManager?: unknown;
    agentConnections?: unknown;
    onAgentConnectionsChanged?: unknown;
    agentManager?: unknown;
    taskRunner?: unknown;
    sourceFolders?: unknown;
    signInWithProvider?: unknown;
    connectProvider?: unknown;
    prepareSignOut?: unknown;
    updates?: unknown;
  };
  if (typeof candidate.openAgentManager !== 'function') return null;
  const openAgentManager = candidate.openAgentManager as (organizationId?: string) => unknown;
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
  const agentManager = normalizeAgentManagerBridge(candidate.agentManager);
  const taskRunner = normalizeTaskRunnerBridge(candidate.taskRunner);
  const sourceFolders = normalizeSourceFolderPicker(candidate.sourceFolders);
  const updates = normalizeUpdateBridge(candidate.updates);
  return {
    platform:
      typeof candidate.platform === 'string' && candidate.platform ? candidate.platform : 'desktop',
    openAgentManager: (organizationId?: string) => {
      const result = openAgentManager(organizationId);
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
    ...(agentManager ? { agentManager } : {}),
    ...(taskRunner ? { taskRunner } : {}),
    ...(sourceFolders ? { sourceFolders } : {}),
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
    ...(updates ? { updates } : {}),
  };
}

const UPDATE_PHASES: ReadonlySet<string> = new Set<DesktopUpdatePhase>([
  'idle',
  'available',
  'downloading',
  'verifying',
  'ready',
  'installing',
  'error',
]);

const UPDATE_FAILURE_KINDS: ReadonlySet<string> = new Set<DesktopUpdateFailureKind>([
  'unavailable',
  'check',
  'check-network',
  'download',
  'download-network',
  'download-space',
  'download-permission',
  'download-busy',
  'install',
  'install-network',
  'fullscreen-timeout',
]);

function normalizeUpdatePresentation(value: unknown): DesktopUpdatePresentation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as {
    phase?: unknown;
    version?: unknown;
    percent?: unknown;
    failure?: unknown;
  };
  if (typeof record.phase !== 'string' || !UPDATE_PHASES.has(record.phase)) return undefined;
  const version =
    typeof record.version === 'string' && record.version.trim() ? record.version.trim() : undefined;
  const percent =
    typeof record.percent === 'number' && Number.isFinite(record.percent)
      ? Math.max(0, Math.min(100, Math.floor(record.percent)))
      : undefined;
  const failure =
    record.phase === 'error' &&
    typeof record.failure === 'string' &&
    UPDATE_FAILURE_KINDS.has(record.failure)
      ? (record.failure as DesktopUpdateFailureKind)
      : undefined;
  return {
    phase: record.phase as DesktopUpdatePhase,
    ...(version === undefined ? {} : { version }),
    ...(percent === undefined ? {} : { percent }),
    ...(failure === undefined ? {} : { failure }),
  };
}

function normalizeUpdateBridge(value: unknown): DesktopUpdateBridge | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { status?: unknown; open?: unknown; subscribe?: unknown };
  if (
    typeof candidate.status !== 'function' ||
    typeof candidate.open !== 'function' ||
    typeof candidate.subscribe !== 'function'
  ) {
    return undefined;
  }
  const status = candidate.status as () => unknown;
  const open = candidate.open as () => unknown;
  const subscribe = candidate.subscribe as (listener: (presentation: unknown) => void) => unknown;
  return {
    status: async () => {
      const presentation = normalizeUpdatePresentation(await status());
      if (presentation === undefined) throw new Error('Update status is unavailable.');
      return presentation;
    },
    open: async () => {
      await open();
    },
    subscribe: (listener) => {
      const unsubscribe = subscribe((presentation) => {
        const normalized = normalizeUpdatePresentation(presentation);
        if (normalized !== undefined) listener(normalized);
      });
      return typeof unsubscribe === 'function' ? (unsubscribe as () => void) : () => {};
    },
  };
}

function normalizeTaskRunnerBridge(value: unknown): DesktopHost['taskRunner'] {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { device?: unknown; start?: unknown; stop?: unknown };
  if (typeof candidate.device !== 'function' || typeof candidate.start !== 'function') {
    return undefined;
  }
  const device = candidate.device as () => unknown;
  const start = candidate.start as () => unknown;
  const stop = typeof candidate.stop === 'function' ? (candidate.stop as () => unknown) : undefined;
  return {
    device: async () => normalizeTaskRunnerDevice(await device()),
    start: async () => {
      await start();
    },
    ...(stop
      ? {
          stop: async () => {
            await stop();
          },
        }
      : {}),
  };
}

function normalizeTaskRunnerDevice(value: unknown): DesktopTaskRunnerDevice {
  if (!value || typeof value !== 'object') return { deviceId: null, deviceName: null };
  const candidate = value as { deviceId?: unknown; deviceName?: unknown };
  return {
    deviceId:
      typeof candidate.deviceId === 'string' && candidate.deviceId.trim()
        ? candidate.deviceId.trim()
        : null,
    deviceName:
      typeof candidate.deviceName === 'string' && candidate.deviceName.trim()
        ? candidate.deviceName.trim()
        : null,
  };
}

function normalizeSourceFolderPicker(value: unknown): DesktopHost['sourceFolders'] {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { pick?: unknown };
  if (typeof candidate.pick !== 'function') return undefined;
  const pick = candidate.pick as () => unknown;
  return {
    pick: async () => {
      const paths = await pick();
      return Array.isArray(paths)
        ? paths
            .filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
            .map((path) => path.trim())
        : [];
    },
  };
}

function normalizeAgentManagerBridge(value: unknown): AgentConnectionsBridge | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as {
    getState?: unknown;
    connect?: unknown;
    disconnect?: unknown;
    onRefresh?: unknown;
  };
  if (
    typeof candidate.getState !== 'function' ||
    typeof candidate.connect !== 'function' ||
    typeof candidate.disconnect !== 'function' ||
    typeof candidate.onRefresh !== 'function'
  ) {
    return undefined;
  }
  const getState = candidate.getState as (organizationRef?: string | null) => unknown;
  const connect = candidate.connect as (
    agents: string[],
    organizationRef: string,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ) => unknown;
  const disconnect = candidate.disconnect as (
    agents: string[],
    organizationRef: string | null,
    profiles?: Record<string, string>,
    editions?: Record<string, string>,
  ) => unknown;
  const onRefresh = candidate.onRefresh as (listener: () => void) => unknown;
  const action = async (result: unknown): Promise<AgentConnectionsActionResult> =>
    normalizeAgentConnectionsResult(await result);
  return {
    getState: async (organizationRef) => action(getState(organizationRef)),
    connect: async (agents, organizationRef, profiles, editions) =>
      action(connect(agents, organizationRef, profiles, editions)),
    disconnect: async (agents, organizationRef, profiles, editions) =>
      action(disconnect(agents, organizationRef, profiles, editions)),
    onRefresh: (listener) => {
      const unsubscribe = onRefresh(listener);
      return typeof unsubscribe === 'function' ? (unsubscribe as () => void) : () => {};
    },
  };
}

function normalizeAgentConnectionsResult(value: unknown): AgentConnectionsActionResult {
  if (!value || typeof value !== 'object') {
    return { ok: false, error: 'Agent manager returned an invalid response.' };
  }
  const result = value as { ok?: unknown; view?: unknown; error?: unknown };
  if (result.ok === true) {
    const view = result.view as AgentConnectionsView | undefined;
    if (view && typeof view === 'object' && Array.isArray(view.agents)) {
      return { ok: true, view };
    }
    return { ok: false, error: 'Agent manager returned an invalid response.' };
  }
  return {
    ok: false,
    error:
      typeof result.error === 'string' && result.error
        ? result.error
        : 'Agent manager request failed.',
  };
}

function normalizeAgentConnections(value: unknown): DesktopAgentConnection[] {
  if (!Array.isArray(value)) return [];
  const connections: DesktopAgentConnection[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { agent?: unknown; organizationId?: unknown };
    if (typeof record.agent !== 'string') continue;
    const agent = record.agent.trim();
    if (!agent || seen.has(agent)) continue;
    seen.add(agent);
    connections.push({
      agent,
      organizationId:
        typeof record.organizationId === 'string' && record.organizationId
          ? record.organizationId
          : null,
    });
  }
  return connections;
}

export function getDesktopHost(): DesktopHost | null {
  if (typeof window === 'undefined') return null;
  return desktopHostFrom((window as unknown as DesktopHostWindow).provonDesktop);
}
