import { BrowserWindow, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import { isExactMainFrameSender } from './desktop-shell.js';
import { agentsWindowFrame, frameInsetsArgument } from './frame-geometry.js';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

export interface AgentWindowOptions {
  pageUrl: string;
  preloadPath: string;
  backgroundColor?: string;
}

export interface AgentWindowController {
  open(): void;
  refresh(): void;
  destroy(): void;
  ownsSender(event: IpcMainInvokeEvent): boolean;
}

export function createAgentWindowController(options: AgentWindowOptions): AgentWindowController {
  let agentsWindow: BrowserWindow | undefined;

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

  function ownsSender(event: IpcMainInvokeEvent): boolean {
    return isExactMainFrameSender(
      event,
      agentsWindow && !agentsWindow.isDestroyed() ? agentsWindow.webContents : undefined,
      options.pageUrl,
    );
  }

  return {
    open,
    refresh,
    ownsSender,
    destroy: () => {
      if (agentsWindow && !agentsWindow.isDestroyed()) agentsWindow.destroy();
      agentsWindow = undefined;
    },
  };
}
