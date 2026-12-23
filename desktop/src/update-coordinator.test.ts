import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdater } from 'electron-updater';
import type { UpdateState } from './update-state.js';

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0' },
}));
vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: {
      autoDownload: true,
      autoInstallOnAppQuit: true,
    } as unknown as AppUpdater,
  },
}));

const { UpdateCoordinator } = await import('./update-coordinator.js');

const coordinators: InstanceType<typeof UpdateCoordinator>[] = [];

afterEach(() => {
  for (const item of coordinators.splice(0)) item.dispose();
  vi.restoreAllMocks();
});

function cancellationToken() {
  return { cancel: vi.fn() };
}

function fixture(version = '1.0.0', enabled = true) {
  const events = new EventEmitter();
  const checkForUpdates = vi.fn(async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: '1.1.0' },
    cancellationToken: cancellationToken(),
  }));
  const downloadUpdate = vi.fn(async () => {
    events.emit('download-progress', { percent: 58 });
    events.emit('download-progress', { percent: 100 });
    events.emit('update-downloaded', { version: '1.1.0' });
    return ['verified-package'];
  });
  const quitAndInstall = vi.fn();
  const beforeRestart = vi.fn(async () => true);
  const states: UpdateState[] = [];
  const updater = Object.assign(events, {
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  }) as unknown as AppUpdater;
  const coordinator = new UpdateCoordinator({
    publish: (state) => {
      states.push(state);
      return state;
    },
    beforeRestart,
    updater,
    enabled: () => enabled,
    currentVersion: () => version,
  });
  coordinators.push(coordinator);
  return {
    coordinator,
    updater,
    events,
    states,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
    beforeRestart,
  };
}

describe('update coordinator', () => {
  it('checks, downloads on demand, then requires separate installation approval', async () => {
    const f = fixture();
    expect(await f.coordinator.check()).toEqual({ phase: 'available', version: '1.1.0' });
    expect(f.downloadUpdate).not.toHaveBeenCalled();
    await expect(f.coordinator.install('1.1.0')).rejects.toThrow(/not ready/);
    await f.coordinator.download('1.1.0');
    expect(f.quitAndInstall).not.toHaveBeenCalled();
    expect(f.beforeRestart).not.toHaveBeenCalled();
    expect(f.coordinator.state).toEqual({ phase: 'ready', version: '1.1.0' });
    await f.coordinator.install('1.1.0');
    expect(f.beforeRestart).toHaveBeenCalledOnce();
    expect(f.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(f.states.map((state) => state.phase)).toEqual([
      'available',
      'downloading',
      'downloading',
      'verifying',
      'ready',
      'installing',
    ]);
    expect(f.updater).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowDowngrade: false,
      allowPrerelease: false,
    });
  });

  it('retains an asynchronous installer failure after quitAndInstall returns', async () => {
    const f = fixture();
    await f.coordinator.check();
    await f.coordinator.download('1.1.0');
    await f.coordinator.install('1.1.0');
    f.events.emit('error', new Error('installer could not start'));
    expect(f.coordinator.state).toMatchObject({
      phase: 'error',
      failedOperation: 'install',
      message: 'installer could not start',
    });
  });

  it('allows another installation attempt after an installer failure', async () => {
    const f = fixture();
    await f.coordinator.check();
    await f.coordinator.download('1.1.0');
    await f.coordinator.install('1.1.0');
    f.events.emit('error', new Error('installer could not start'));
    expect(await f.coordinator.install('1.1.0')).toEqual({
      phase: 'installing',
      version: '1.1.0',
    });
    expect(f.downloadUpdate).toHaveBeenCalledOnce();
    expect(f.quitAndInstall).toHaveBeenCalledTimes(2);
  });

  it('waits for platform preparation after update-downloaded and rejects stale approval', async () => {
    const f = fixture();
    const prepared = Promise.withResolvers<string[]>();
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', { version: '1.1.0' });
      return prepared.promise;
    });
    await f.coordinator.check();
    await expect(f.coordinator.download('1.2.0')).rejects.toThrow(/no longer current/);
    const downloading = f.coordinator.download('1.1.0');
    await Promise.resolve();
    await Promise.resolve();
    try {
      expect(f.coordinator.state.phase).not.toBe('ready');
      await expect(f.coordinator.install('1.1.0')).rejects.toThrow(/not ready/);
    } finally {
      prepared.resolve(['verified']);
      await downloading;
    }
    expect(f.coordinator.state.phase).toBe('ready');
  });

  it('consumes late updater errors until an in-flight check settles after disposal', async () => {
    const f = fixture();
    const checked = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>();
    f.checkForUpdates.mockImplementation(() => checked.promise);
    const pending = f.coordinator.check();
    await Promise.resolve();
    f.coordinator.dispose();
    expect(() => f.events.emit('error', new Error('late network failure'))).not.toThrow();
    checked.reject(new Error('offline'));
    await pending;
    await Promise.resolve();
    await Promise.resolve();
    expect(f.events.listenerCount('error')).toBe(0);
  });

  it('joins checks and downloads without retargeting a prepared release', async () => {
    const f = fixture();
    const checked = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>();
    f.checkForUpdates.mockImplementation(() => checked.promise);
    const checking = f.coordinator.check();
    const manual = f.coordinator.check(true);
    const firstDownload = f.coordinator.download('1.1.0');
    const secondDownload = f.coordinator.download('1.1.0');
    checked.resolve({
      isUpdateAvailable: true,
      updateInfo: { version: '1.1.0' },
      cancellationToken: cancellationToken(),
    });
    await Promise.all([checking, manual, firstDownload, secondDownload]);
    expect(f.checkForUpdates).toHaveBeenCalledOnce();
    expect(f.downloadUpdate).toHaveBeenCalledOnce();
    await f.coordinator.check(true);
    expect(f.checkForUpdates).toHaveBeenCalledOnce();
    await expect(f.coordinator.install('1.2.0')).rejects.toThrow(/not ready/);
  });

  it('keeps automatic failures silent and exposes a manual caller joining the same check', async () => {
    const f = fixture();
    f.checkForUpdates.mockRejectedValue(new Error('offline'));
    expect(await f.coordinator.check()).toMatchObject({
      phase: 'error',
      failedOperation: 'check',
    });
    expect(f.states).toEqual([]);
    await Promise.all([f.coordinator.check(), f.coordinator.check(true)]);
    expect(f.states).toEqual([
      expect.objectContaining({ phase: 'error', failedOperation: 'check' }),
    ]);
    expect(f.downloadUpdate).not.toHaveBeenCalled();
  });

  it('reports updates unavailable when the build has no packaged feed', async () => {
    const f = fixture('1.0.0', false);
    const state = await f.coordinator.check(true);
    expect(state).toMatchObject({
      phase: 'error',
      failedOperation: 'check',
      checkFailure: 'unavailable',
      message: expect.stringMatching(/not available/),
    });
    expect(f.checkForUpdates).not.toHaveBeenCalled();
    expect(f.states).toHaveLength(1);
  });

  it.each(['1.0.0', '0.9.0', '1.0.0-beta.1', 'invalid'])(
    'does not download or install inapplicable version %s',
    async (version) => {
      const f = fixture();
      f.checkForUpdates.mockResolvedValue({
        isUpdateAvailable: true,
        updateInfo: { version },
        cancellationToken: cancellationToken(),
      });
      await f.coordinator.check();
      expect(f.coordinator.state).toEqual({ phase: 'idle' });
      await expect(f.coordinator.download('1.1.0')).rejects.toThrow(/No checked update/);
      expect(f.downloadUpdate).not.toHaveBeenCalled();
    },
  );

  it('ignores a newer feed version that the provider marks as not available', async () => {
    const f = fixture();
    f.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: false,
      updateInfo: { version: '1.1.0' },
      cancellationToken: cancellationToken(),
    });
    await f.coordinator.check();
    expect(f.coordinator.state).toEqual({ phase: 'idle' });
  });

  it('retains retry state after download failure and never equates 100 percent with readiness', async () => {
    const f = fixture();
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('download-progress', { percent: 100 });
      throw new Error('signature rejected');
    });
    await f.coordinator.check();
    expect(await f.coordinator.download('1.1.0')).toMatchObject({
      phase: 'error',
      failedOperation: 'download',
    });
    await expect(f.coordinator.install('1.1.0')).rejects.toThrow(/not ready/);
    await f.coordinator.download('1.1.0');
    expect(f.coordinator.state.phase).toBe('ready');
    expect(f.quitAndInstall).not.toHaveBeenCalled();
  });

  it('classifies download filesystem failures and retains safe diagnostics', async () => {
    const f = fixture();
    f.downloadUpdate.mockRejectedValueOnce(
      Object.assign(new Error('disk full'), { code: 'ENOSPC', path: '/tmp/Provon.zip' }),
    );
    await f.coordinator.check();
    const state = await f.coordinator.download('1.1.0');
    expect(state).toMatchObject({
      phase: 'error',
      failedOperation: 'download',
      downloadFailure: 'space',
    });
    expect(state.technicalDetails).toContain('ENOSPC');
    expect(state.technicalDetails).toContain('/tmp/Provon.zip');
  });

  it('refuses handoff after failed preparation while retaining the prepared package', async () => {
    const f = fixture();
    f.beforeRestart.mockRejectedValueOnce(new Error('could not prepare'));
    await f.coordinator.check();
    await f.coordinator.download('1.1.0');
    expect(await f.coordinator.install('1.1.0')).toMatchObject({
      phase: 'error',
      failedOperation: 'install',
      message: 'could not prepare',
    });
    expect(f.quitAndInstall).not.toHaveBeenCalled();
    await f.coordinator.install('1.1.0');
    expect(f.downloadUpdate).toHaveBeenCalledOnce();
    expect(f.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('returns to ready when beforeRestart declines installation', async () => {
    const f = fixture();
    f.beforeRestart.mockResolvedValueOnce(false);
    await f.coordinator.check();
    await f.coordinator.download('1.1.0');
    expect(await f.coordinator.install('1.1.0')).toEqual({ phase: 'ready', version: '1.1.0' });
    expect(f.quitAndInstall).not.toHaveBeenCalled();
  });

  it('does not publish late check completion after disposal', async () => {
    const f = fixture();
    const checked = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>();
    f.checkForUpdates.mockImplementation(() => checked.promise);
    const pending = f.coordinator.check();
    f.coordinator.dispose();
    checked.resolve({
      isUpdateAvailable: true,
      updateInfo: { version: '1.1.0' },
      cancellationToken: cancellationToken(),
    });
    expect(await pending).toEqual({ phase: 'idle' });
    expect(f.states).toEqual([]);
  });
});

describe('downloadFailureDetails', () => {
  it('maps filesystem codes and joins structured diagnostics', async () => {
    const { downloadFailureDetails } = await import('./update-error.js');
    expect(downloadFailureDetails(Object.assign(new Error('denied'), { code: 'EACCES' }))).toEqual({
      downloadFailure: 'permission',
      technicalDetails: 'EACCES\ndenied',
    });
    expect(
      downloadFailureDetails(Object.assign(new Error('busy'), { code: 'EBUSY' })),
    ).toMatchObject({ downloadFailure: 'busy' });
    expect(downloadFailureDetails(new Error('plain failure'))).toEqual({});
    expect(downloadFailureDetails(null)).toEqual({});
  });
});
