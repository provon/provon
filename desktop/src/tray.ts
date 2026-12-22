import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { join } from 'node:path';

export interface DesktopTrayOptions {
  readonly assetsDir: string;
  readonly version: string;
  readonly showWindow: () => void;
  readonly openAgents: () => void;
  readonly quit: () => void;
}

export function createDesktopTray(options: DesktopTrayOptions): Tray {
  const tray = new Tray(loadTrayIcon(options.assetsDir));
  const menu = Menu.buildFromTemplate([
    { label: 'Open Provon', click: () => options.showWindow() },
    { label: 'Agents on This Computer…', click: () => options.openAgents() },
    { label: `Provon ${options.version}`, enabled: false },
    { type: 'separator' },
    { label: 'Quit Provon', click: () => options.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip('Provon');

  if (process.platform !== 'darwin') {
    tray.on('click', () => options.showWindow());
    tray.on('double-click', () => options.showWindow());
  }

  console.log('[desktop] tray ready');
  return tray;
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
