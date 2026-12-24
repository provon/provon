import { BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import type {
  AgentConnectionsView,
  ConnectAgentsInput,
  DisconnectAgentsInput,
} from './agent-connections.js';
import { isExactMainFrameSender } from './desktop-shell.js';
import { agentsWindowFrame, frameInsetsArgument } from './frame-geometry.js';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

export interface AgentWindowOptions {
  pageUrl: string;
  preloadPath: string;
  getView(): Promise<AgentConnectionsView>;
  connect(input: ConnectAgentsInput): Promise<AgentConnectionsView>;
  disconnect(input: DisconnectAgentsInput): Promise<AgentConnectionsView>;
  backgroundColor?: string;
}

export interface AgentWindowController {
  open(): void;
  refresh(): void;
  destroy(): void;
}

type AgentActionResult = { ok: true; view: AgentConnectionsView } | { ok: false; error: string };

export function createAgentWindowController(options: AgentWindowOptions): AgentWindowController {
  let agentsWindow: BrowserWindow | undefined;

  const isAgentSender = (event: IpcMainInvokeEvent): boolean =>
    isExactMainFrameSender(
      event,
      agentsWindow && !agentsWindow.isDestroyed() ? agentsWindow.webContents : undefined,
      options.pageUrl,
    );

  const run = async (action: () => Promise<AgentConnectionsView>): Promise<AgentActionResult> => {
    try {
      return { ok: true, view: await action() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  ipcMain.handle('provon:agents:get', async (event): Promise<AgentActionResult> => {
    if (!isAgentSender(event))
      return { ok: false, error: 'Unavailable outside the Agents window.' };
    return run(options.getView);
  });
  ipcMain.handle(
    'provon:agents:connect',
    async (event, payload: unknown): Promise<AgentActionResult> => {
      if (!isAgentSender(event))
        return { ok: false, error: 'Unavailable outside the Agents window.' };
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      const projectRef = action.projectRef;
      if (!projectRef) return { ok: false, error: 'Open a project to connect an agent.' };
      return run(() => options.connect({ ...action, projectRef }));
    },
  );
  ipcMain.handle(
    'provon:agents:disconnect',
    async (event, payload: unknown): Promise<AgentActionResult> => {
      if (!isAgentSender(event))
        return { ok: false, error: 'Unavailable outside the Agents window.' };
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      return run(() => options.disconnect(action));
    },
  );
  function open(): void {
    if (agentsWindow && !agentsWindow.isDestroyed()) {
      if (agentsWindow.isMinimized()) agentsWindow.restore();
      agentsWindow.show();
      agentsWindow.focus();
      return;
    }
    agentsWindow = new BrowserWindow({
      width: 680,
      height: 540,
      minWidth: 560,
      minHeight: 420,
      title: 'Agents on This Computer · Provon',
      backgroundColor:
        options.backgroundColor ?? windowBackgroundColor(nativeTheme.shouldUseDarkColors),
      show: true,
      // The shell-owned page reserves the top-left strip for the traffic lights
      // and carries its own drag bar.
      ...(process.platform === 'darwin'
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: agentsWindowFrame.trafficLights,
            acceptFirstMouse: true,
          }
        : {}),
      webPreferences: {
        preload: options.preloadPath,
        additionalArguments:
          process.platform === 'darwin' ? [frameInsetsArgument(agentsWindowFrame)] : [],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    relayFullscreen(agentsWindow);
    agentsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    agentsWindow.webContents.on('will-navigate', (event, url) => {
      if (url !== options.pageUrl) event.preventDefault();
    });
    agentsWindow.webContents.on('will-redirect', (event) => {
      event.preventDefault();
    });
    agentsWindow.on('closed', () => {
      agentsWindow = undefined;
    });
    void agentsWindow.loadURL(options.pageUrl);
  }

  function refresh(): void {
    if (agentsWindow && !agentsWindow.isDestroyed()) {
      agentsWindow.webContents.send('provon:agents:refresh');
    }
  }

  return {
    open,
    refresh,
    destroy: () => {
      if (agentsWindow && !agentsWindow.isDestroyed()) agentsWindow.destroy();
      agentsWindow = undefined;
    },
  };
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
