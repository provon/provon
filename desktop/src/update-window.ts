import type { BrowserWindow } from 'electron';
import { UpdatePreparationError } from './update-error.js';

const FULLSCREEN_EXIT_TIMEOUT_MS = 5000;

type UpdateWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFullScreen' | 'setFullScreen'> &
  Pick<BrowserWindow, 'once' | 'off'>;

/**
 * Leaves macOS fullscreen before an installation confirmation is shown.
 * Returns false when the window closes during the transition; a missing native
 * completion event fails rather than authorizing installation.
 */
export function leaveFullscreenForUpdate(
  window: UpdateWindow,
  platform: NodeJS.Platform = process.platform,
  timeoutMs = FULLSCREEN_EXIT_TIMEOUT_MS,
): Promise<boolean> {
  if (window.isDestroyed()) return Promise.resolve(false);
  if (platform !== 'darwin' || !window.isFullScreen()) return Promise.resolve(true);
  return new Promise<boolean>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(deadline);
      window.off('leave-full-screen', left);
      window.off('closed', closed);
    };
    const left = (): void => {
      cleanup();
      resolve(true);
    };
    const closed = (): void => {
      cleanup();
      resolve(false);
    };
    const deadline = setTimeout(() => {
      cleanup();
      reject(
        new UpdatePreparationError(
          'fullscreen-timeout',
          'Provon could not leave fullscreen. Exit fullscreen and try again.',
        ),
      );
    }, timeoutMs);
    window.once('leave-full-screen', left);
    window.once('closed', closed);
    try {
      window.setFullScreen(false);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
