import type { BrowserWindow } from 'electron';
import { describe, expect, it } from 'vitest';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

function fakeWindow() {
  const listeners = new Map<string, () => void>();
  const webContentsListeners = new Map<string, () => void>();
  const sent: unknown[][] = [];
  let fullscreen = false;
  const window = {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    on: (event: string, listener: () => void) => {
      listeners.set(event, listener);
    },
    webContents: {
      send: (...args: unknown[]) => sent.push(args),
      on: (event: string, listener: () => void) => {
        webContentsListeners.set(event, listener);
      },
    },
  } as unknown as BrowserWindow;
  return {
    window,
    sent,
    listeners,
    webContentsListeners,
    setFullscreen(value: boolean) {
      fullscreen = value;
    },
  };
}

describe('relayFullscreen', () => {
  it('sends native fullscreen transitions and resends the state after a load', () => {
    const fake = fakeWindow();
    relayFullscreen(fake.window);

    fake.setFullscreen(true);
    fake.listeners.get('enter-full-screen')?.();
    fake.setFullscreen(false);
    fake.listeners.get('leave-full-screen')?.();
    fake.setFullscreen(true);
    fake.webContentsListeners.get('did-finish-load')?.();

    expect(fake.sent).toEqual([
      ['provon:window:fullscreen', true],
      ['provon:window:fullscreen', false],
      ['provon:window:fullscreen', true],
    ]);
  });
});

describe('windowBackgroundColor', () => {
  it('maps the resolved color scheme to the window background', () => {
    expect(windowBackgroundColor(true)).toBe('#0d0d0d');
    expect(windowBackgroundColor(false)).toBe('#f9f9f9');
  });
});
