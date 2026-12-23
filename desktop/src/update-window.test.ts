import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leaveFullscreenForUpdate } from './update-window.js';

class FakeWindow extends EventEmitter {
  destroyed = false;
  fullscreen = true;

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFullScreen(): boolean {
    return this.fullscreen;
  }

  setFullScreen(value: boolean): void {
    this.fullscreen = value;
    if (!value) queueMicrotask(() => this.emit('leave-full-screen'));
  }
}

function target(window: FakeWindow) {
  return window as unknown as Parameters<typeof leaveFullscreenForUpdate>[0];
}

afterEach(() => {
  vi.useRealTimers();
});

describe('leaveFullscreenForUpdate', () => {
  it('succeeds immediately when not in macOS fullscreen', async () => {
    const window = new FakeWindow();
    await expect(leaveFullscreenForUpdate(target(window), 'win32')).resolves.toBe(true);
    window.fullscreen = false;
    await expect(leaveFullscreenForUpdate(target(window), 'darwin')).resolves.toBe(true);
  });

  it('waits for the macOS leave-full-screen transition', async () => {
    const window = new FakeWindow();
    await expect(leaveFullscreenForUpdate(target(window), 'darwin')).resolves.toBe(true);
    expect(window.fullscreen).toBe(false);
  });

  it('returns false when the window closes during the transition', async () => {
    const window = new FakeWindow();
    window.setFullScreen = function setFullScreen(value: boolean): void {
      this.fullscreen = value;
      queueMicrotask(() => this.emit('closed'));
    };
    await expect(leaveFullscreenForUpdate(target(window), 'darwin')).resolves.toBe(false);
  });

  it('rejects when macOS does not report completion in time', async () => {
    vi.useFakeTimers();
    const window = new FakeWindow();
    window.setFullScreen = function setFullScreen(value: boolean): void {
      this.fullscreen = value;
    };
    const pending = leaveFullscreenForUpdate(target(window), 'darwin');
    const failed = expect(pending).rejects.toMatchObject({
      kind: 'fullscreen-timeout',
      message: expect.stringMatching(/leave fullscreen/),
    });
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(window.listenerCount('leave-full-screen')).toBe(0);
    expect(window.listenerCount('closed')).toBe(0);
  });

  it('returns false for a destroyed window', async () => {
    const window = new FakeWindow();
    window.destroyed = true;
    await expect(leaveFullscreenForUpdate(target(window), 'darwin')).resolves.toBe(false);
  });
});
