import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { join } from 'node:path';
import type { UpdateState } from './update-state.js';

export interface DesktopTrayOptions {
  readonly assetsDir: string;
  readonly version: string;
  readonly showWindow: () => void;
  readonly openAgents: () => void;
  readonly checkForUpdates: () => void;
  readonly quit: () => void;
}

export interface DesktopTray {
  destroy(): void;
  setUpdateState(state: UpdateState): void;
}

export interface TrayUpdateItem {
  readonly label: string;
  readonly enabled: boolean;
}

/** Menu item label that reflects the current update state without opening dialogs. */
export function trayUpdateItem(state: UpdateState): TrayUpdateItem {
  if (state.phase === 'available') {
    return {
      label: state.version ? `Update to Provon ${state.version}…` : 'Update Available…',
      enabled: true,
    };
  }
  if (state.phase === 'downloading') {
    const percent =
      state.percent === undefined
        ? undefined
        : Math.max(0, Math.min(100, Math.floor(state.percent)));
    return {
      label: percent === undefined ? 'Downloading Update…' : `Downloading Update… ${percent}%`,
      enabled: true,
    };
  }
  if (state.phase === 'verifying') return { label: 'Verifying Update…', enabled: true };
  if (state.phase === 'ready') {
    return {
      label: state.version ? `Restart to Update to ${state.version}…` : 'Restart to Update…',
      enabled: true,
    };
  }
  if (state.phase === 'installing') return { label: 'Installing Update…', enabled: false };
  if (state.phase === 'error' && state.failedOperation === 'install') {
    return {
      label: state.version ? `Retry Update to Provon ${state.version}…` : 'Retry Update…',
      enabled: true,
    };
  }
  return { label: 'Check for Updates…', enabled: true };
}

export function createDesktopTray(options: DesktopTrayOptions): DesktopTray {
  const tray = new Tray(loadTrayIcon(options.assetsDir));
  let updateItem = trayUpdateItem({ phase: 'idle' });

  const render = (): void => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Provon', click: () => options.showWindow() },
        { label: 'Agents on This Computer…', click: () => options.openAgents() },
        { type: 'separator' },
        {
          label: updateItem.label,
          enabled: updateItem.enabled,
          click: () => options.checkForUpdates(),
        },
        { type: 'separator' },
        { label: `Provon ${options.version}`, enabled: false },
        { label: 'Quit Provon', click: () => options.quit() },
      ]),
    );
  };

  render();
  tray.setToolTip('Provon');

  if (process.platform !== 'darwin') {
    tray.on('click', () => options.showWindow());
    tray.on('double-click', () => options.showWindow());
  }

  console.log('[desktop] tray ready');
  return {
    destroy: () => tray.destroy(),
    setUpdateState: (state) => {
      const next = trayUpdateItem(state);
      if (next.label === updateItem.label && next.enabled === updateItem.enabled) return;
      updateItem = next;
      render();
    },
  };
}

function loadTrayIcon(assetsDir: string): NativeImage {
  const isMac = process.platform === 'darwin';
  const iconPath = join(assetsDir, isMac ? 'trayTemplate.png' : 'tray-icon.png');
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    throw new Error(`Provon tray icon could not be loaded: ${iconPath}`);
  }
  if (isMac) image.setTemplateImage(true);
  return image;
}
