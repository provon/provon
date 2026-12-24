import { BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import { isExactMainFrameSender } from './desktop-shell.js';
import { agentsWindowFrame, frameInsetsArgument } from './frame-geometry.js';
import type { RemoteInput, RemoteOrigins, RemoteSource, SavedRemote } from './remote-config.js';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

export interface RemoteSettingsState {
  effective: RemoteOrigins;
  defaults: RemoteOrigins;
  saved: SavedRemote;
  overrides: {
    workbench: Extract<RemoteSource, 'cli' | 'env'> | null;
    api: Extract<RemoteSource, 'cli' | 'env'> | null;
  };
}

export type RemoteSettingsResult =
  | { ok: true; applied: boolean }
  | { ok: false; error: string; cancelled?: boolean };

export interface RemoteSettingsOptions {
  pageUrl: string;
  preloadPath: string;
  backgroundColor?: string;
  getState(): Promise<RemoteSettingsState> | RemoteSettingsState;
  save(input: RemoteInput): Promise<RemoteSettingsResult>;
  reset(): Promise<RemoteSettingsResult>;
}

export interface RemoteSettingsController {
  open(): Promise<void>;
  close(): void;
  destroy(): void;
}

export function createRemoteSettingsController(
  options: RemoteSettingsOptions,
): RemoteSettingsController {
  let settingsWindow: BrowserWindow | undefined;
  let closed: Promise<void> | undefined;
  let resolveClosed: (() => void) | undefined;

  const isSettingsSender = (event: IpcMainInvokeEvent): boolean =>
    isExactMainFrameSender(
      event,
      settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow.webContents : undefined,
      options.pageUrl,
    );

  ipcMain.handle('provon:remote:get', async (event) => {
    if (!isSettingsSender(event)) {
      return { ok: false, error: 'Unavailable outside the Server window.' };
    }
    try {
      return { ok: true, state: await options.getState() };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:remote:save', async (event, payload: unknown) => {
    if (!isSettingsSender(event)) {
      return { ok: false, error: 'Unavailable outside the Server window.' };
    }
    const input = parseRemoteInput(payload);
    if (!input) return { ok: false, error: 'Enter a valid server URL.' };
    return options.save(input);
  });
  ipcMain.handle('provon:remote:reset', async (event) => {
    if (!isSettingsSender(event)) {
      return { ok: false, error: 'Unavailable outside the Server window.' };
    }
    return options.reset();
  });
  ipcMain.handle('provon:remote:close', (event) => {
    if (isSettingsSender(event)) setImmediate(close);
    return { ok: true };
  });

  function open(): Promise<void> {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.show();
      settingsWindow.focus();
      return closed ?? Promise.resolve();
    }
    closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const window = new BrowserWindow({
      width: 520,
      height: 560,
      minWidth: 460,
      minHeight: 460,
      title: 'Server · Provon',
      show: true,
      backgroundColor:
        options.backgroundColor ?? windowBackgroundColor(nativeTheme.shouldUseDarkColors),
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
    settingsWindow = window;
    relayFullscreen(window);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== options.pageUrl) event.preventDefault();
    });
    window.webContents.on('will-redirect', (event) => {
      event.preventDefault();
    });
    window.on('closed', () => {
      if (settingsWindow === window) settingsWindow = undefined;
      resolveClosed?.();
      resolveClosed = undefined;
      closed = undefined;
    });
    void window.loadURL(options.pageUrl);
    return closed;
  }

  function close(): void {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  }

  function destroy(): void {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.destroy();
    settingsWindow = undefined;
  }

  return { open, close, destroy };
}

function parseRemoteInput(payload: unknown): RemoteInput | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = payload as { workbenchUrl?: unknown; apiUrl?: unknown };
  const workbenchUrl = parseUrlField(raw.workbenchUrl);
  const apiUrl = parseUrlField(raw.apiUrl);
  if (workbenchUrl === null || apiUrl === null) return null;
  return {
    ...(workbenchUrl ? { workbenchUrl } : {}),
    ...(apiUrl ? { apiUrl } : {}),
  };
}

function parseUrlField(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > 2048) return null;
  return trimmed ? trimmed : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
