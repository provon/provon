import { BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import type { AgentConnectionsView } from './agent-connections.js';
import { agentsWindowFrame, frameInsetsArgument } from './frame-geometry.js';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

export interface AgentWindowOptions {
  assetsDir: string;
  preloadPath: string;
  getView(): Promise<AgentConnectionsView>;
  connect(
    agents: string[],
    projectRef: string,
    profiles?: Record<string, string>,
  ): Promise<AgentConnectionsView>;
  disconnect(
    agents: string[],
    projectRef: string | null,
    profiles?: Record<string, string>,
  ): Promise<AgentConnectionsView>;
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
    Boolean(
      agentsWindow &&
      !agentsWindow.isDestroyed() &&
      event.sender.id === agentsWindow.webContents.id,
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
      return run(() => options.connect(action.agents, projectRef, action.profiles));
    },
  );
  ipcMain.handle(
    'provon:agents:disconnect',
    async (event, payload: unknown): Promise<AgentActionResult> => {
      if (!isAgentSender(event))
        return { ok: false, error: 'Unavailable outside the Agents window.' };
      const action = parseAgentAction(payload);
      if (!action) return { ok: false, error: 'Select one or more agents first.' };
      return run(() => options.disconnect(action.agents, action.projectRef, action.profiles));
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
    agentsWindow.on('closed', () => {
      agentsWindow = undefined;
    });
    void agentsWindow.loadFile(join(options.assetsDir, 'agents.html'));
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

function parseAgentAction(
  payload: unknown,
): { agents: string[]; projectRef: string | null; profiles?: Record<string, string> } | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as { agents?: unknown; projectRef?: unknown; profiles?: unknown };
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
  const profiles = parseAgentProfiles(raw.profiles);
  if (profiles === null) return null;
  return { agents, projectRef, ...(profiles ? { profiles } : {}) };
}

function parseAgentProfiles(raw: unknown): Record<string, string> | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const profiles: Record<string, string> = {};
  for (const [agent, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!agent.trim() || agent.length > 64 || typeof value !== 'string') return null;
    const profile = value.trim();
    if (!profile || profile.length > 100) return null;
    profiles[agent] = profile;
  }
  return Object.keys(profiles).length > 0 ? profiles : undefined;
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
