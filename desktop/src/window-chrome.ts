import type { BrowserWindow } from 'electron';

/** Native window surfaces shared by the main and Agents windows. */

/** Window background for the resolved color scheme; also used while a page loads. */
export function windowBackgroundColor(dark: boolean): string {
  return dark ? '#0d0d0d' : '#f9f9f9';
}

/**
 * Relays native fullscreen transitions to the preload so the shared Workbench
 * CSS can drop the space reserved for the traffic lights and window controls.
 */
export function relayFullscreen(window: BrowserWindow): void {
  const send = (): void => {
    if (!window.isDestroyed())
      window.webContents.send('provon:window:fullscreen', window.isFullScreen());
  };
  window.on('enter-full-screen', send);
  window.on('leave-full-screen', send);
  // Reloads register a fresh preload listener; resend the current state.
  window.webContents.on('did-finish-load', send);
}
