import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { UpdatePreparationError } from './update-error.js';
import type { UpdateState } from './update-state.js';
import { createUpdatePrompts, updateFailureCopy } from './update-prompts.js';

function fixture(initial: UpdateState = { phase: 'idle' }) {
  let state: UpdateState = initial;
  const download = vi.fn(
    async (version: string): Promise<UpdateState> => ({ phase: 'ready', version }),
  );
  const install = vi.fn(
    async (version: string): Promise<UpdateState> => ({ phase: 'installing', version }),
  );
  const check = vi.fn(async (_manual?: boolean, _force?: boolean): Promise<UpdateState> => state);
  const dialogs: MessageBoxOptions[] = [];
  const responses: Array<number | undefined> = [];
  const showMessageBox = vi.fn(
    async (_window: BrowserWindow | undefined, options: MessageBoxOptions) => {
      dialogs.push(options);
      return { response: responses.shift() ?? options.cancelId ?? 0 };
    },
  );
  const ensureVisible = vi.fn();
  const prepareWindow = vi.fn(async () => true);
  let parent: BrowserWindow | undefined;
  let quitting = false;
  const prompts = createUpdatePrompts({
    coordinator: {
      get state() {
        return state;
      },
      download,
      install,
    },
    schedule: { check },
    currentVersion: () => '1.0.0',
    parentWindow: () => parent,
    prepareWindow,
    ensureVisible,
    showMessageBox,
    isQuitting: () => quitting,
  });
  return {
    prompts,
    download,
    install,
    check,
    dialogs,
    responses,
    ensureVisible,
    prepareWindow,
    setState(next: UpdateState) {
      state = next;
    },
    setParent(next: BrowserWindow | undefined) {
      parent = next;
    },
    setQuitting(value: boolean) {
      quitting = value;
    },
  };
}

describe('update prompts', () => {
  it('shows the installed version when no update is available', async () => {
    const f = fixture();
    await f.prompts.checkForUpdates();
    expect(f.check).toHaveBeenCalledWith(true);
    expect(f.dialogs).toHaveLength(1);
    expect(f.dialogs[0]).toMatchObject({
      type: 'info',
      message: 'Provon is up to date.',
      detail: expect.stringContaining('Provon 1.0.0'),
      buttons: ['OK'],
    });
    expect(f.download).not.toHaveBeenCalled();
  });

  it('downloads only after confirmation and prompts for installation separately', async () => {
    const f = fixture({ phase: 'available', version: '1.1.0' });
    f.responses.push(0, 0);
    await f.prompts.checkForUpdates();
    expect(f.check).toHaveBeenCalledWith(true);
    expect(f.dialogs.map((dialog) => dialog.message)).toEqual([
      'Provon 1.1.0 is available.',
      'Restart to update Provon to 1.1.0?',
    ]);
    expect(f.dialogs[0]?.buttons).toEqual(['Download Update', 'Later']);
    expect(f.dialogs[1]?.buttons).toEqual(['Restart and Install', 'Later']);
    expect(f.download).toHaveBeenCalledWith('1.1.0');
    expect(f.install).toHaveBeenCalledWith('1.1.0');
    expect(f.ensureVisible).toHaveBeenCalled();
  });

  it('leaves the update available when the user declines downloading', async () => {
    const f = fixture({ phase: 'available', version: '1.1.0' });
    f.responses.push(1);
    await f.prompts.checkForUpdates();
    expect(f.download).not.toHaveBeenCalled();
    expect(f.install).not.toHaveBeenCalled();
  });

  it('prompts installation for a ready update without rechecking the feed', async () => {
    const f = fixture({ phase: 'ready', version: '1.1.0' });
    f.responses.push(1);
    await f.prompts.checkForUpdates();
    expect(f.check).not.toHaveBeenCalled();
    expect(f.install).not.toHaveBeenCalled();
    expect(f.dialogs[0]?.message).toBe('Restart to update Provon to 1.1.0?');
  });

  it('retries a failed installation without rechecking the feed', async () => {
    const f = fixture({
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'install',
      message: 'installer failed',
    });
    f.responses.push(0);
    await f.prompts.checkForUpdates();
    expect(f.check).not.toHaveBeenCalled();
    expect(f.dialogs.map((dialog) => dialog.message)).toEqual([
      'Restart to update Provon to 1.1.0?',
    ]);
    expect(f.install).toHaveBeenCalledWith('1.1.0');
    expect(f.ensureVisible).toHaveBeenCalled();
  });

  it('leaves a failed installation untouched when the retry is postponed', async () => {
    const f = fixture({
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'install',
      message: 'installer failed',
    });
    f.responses.push(1);
    await f.prompts.checkForUpdates();
    expect(f.install).not.toHaveBeenCalled();
  });

  it('reports a fresh installation failure after a retry attempt', async () => {
    const f = fixture({
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'install',
      message: 'first failure',
    });
    const failure: UpdateState = {
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'install',
      message: 'second failure',
    };
    f.install.mockResolvedValueOnce(failure);
    f.responses.push(0);
    await f.prompts.checkForUpdates();
    expect(f.dialogs.at(-1)).toMatchObject({
      type: 'error',
      message: 'The update could not be installed.',
      detail: 'Choose Check for Updates to try again.',
    });
    expect(f.dialogs.at(-1)?.detail).not.toContain('second failure');
    f.setState(failure);
    f.responses.push(0);
    await f.prompts.checkForUpdates();
    expect(f.install).toHaveBeenCalledTimes(2);
  });

  it('installs a ready update after explicit confirmation', async () => {
    const f = fixture({ phase: 'ready', version: '1.1.0' });
    f.responses.push(0);
    await f.prompts.checkForUpdates();
    expect(f.install).toHaveBeenCalledWith('1.1.0');
  });

  it('shows download progress when checked during an active download', async () => {
    const f = fixture({ phase: 'downloading', version: '1.1.0', percent: 42.9 });
    await f.prompts.checkForUpdates();
    expect(f.check).not.toHaveBeenCalled();
    expect(f.ensureVisible).toHaveBeenCalled();
    expect(f.dialogs[0]).toMatchObject({
      message: 'Downloading Provon 1.1.0…',
      detail: expect.stringContaining('42% downloaded'),
    });
  });

  it('reports a download failure once and does not offer installation', async () => {
    const f = fixture({ phase: 'available', version: '1.1.0' });
    f.responses.push(0);
    const failure: UpdateState = {
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'download',
      downloadFailure: 'space',
      message: 'disk full',
    };
    f.download.mockResolvedValueOnce(failure);
    await f.prompts.checkForUpdates();
    await f.prompts.reportFailure(failure);
    expect(f.install).not.toHaveBeenCalled();
    expect(f.dialogs).toHaveLength(2);
    expect(f.dialogs[1]).toMatchObject({
      type: 'error',
      message: 'Provon 1.1.0 could not be downloaded because the disk is full.',
    });
  });

  it('blocks installation when the window cannot prepare for restart', async () => {
    const f = fixture({ phase: 'ready', version: '1.1.0' });
    const parent = { isDestroyed: () => false } as unknown as BrowserWindow;
    f.setParent(parent);
    f.prepareWindow.mockRejectedValueOnce(
      new UpdatePreparationError(
        'fullscreen-timeout',
        'Provon could not leave fullscreen. Exit fullscreen and try again.',
      ),
    );
    await f.prompts.checkForUpdates();
    expect(f.install).not.toHaveBeenCalled();
    expect(f.dialogs).toHaveLength(1);
    expect(f.dialogs[0]).toMatchObject({
      type: 'error',
      message: 'The update could not be installed.',
      detail: 'Exit fullscreen and try again.',
      buttons: ['OK', 'View Technical Details…'],
    });
  });

  it('aborts silently when the window closes during preparation', async () => {
    const f = fixture({ phase: 'ready', version: '1.1.0' });
    f.setParent({ isDestroyed: () => false } as unknown as BrowserWindow);
    f.prepareWindow.mockResolvedValueOnce(false);
    await f.prompts.checkForUpdates();
    expect(f.dialogs).toEqual([]);
    expect(f.install).not.toHaveBeenCalled();
  });

  it('surfaces a stale download rejection and skips installation', async () => {
    const f = fixture({ phase: 'available', version: '1.1.0' });
    f.responses.push(0);
    f.download.mockRejectedValueOnce(new Error('The selected update is no longer current.'));
    await f.prompts.checkForUpdates();
    expect(f.install).not.toHaveBeenCalled();
    expect(f.dialogs.at(-1)).toMatchObject({
      type: 'error',
      message: 'Provon 1.1.0 could not be downloaded.',
      detail: 'Choose Check for Updates to try again.',
    });
  });

  it('keeps raw download diagnostics behind an explicit details request', async () => {
    const f = fixture();
    const failure: UpdateState = {
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'download',
      downloadFailure: 'space',
      message: 'disk full',
      technicalDetails: 'ENOSPC\n/tmp/Provon.zip',
    };
    f.responses.push(1, 0);
    await f.prompts.reportFailure(failure);
    expect(f.dialogs).toHaveLength(2);
    expect(f.dialogs[0]).toMatchObject({
      type: 'error',
      message: 'Provon 1.1.0 could not be downloaded because the disk is full.',
      detail: 'Free up disk space, then choose Check for Updates to try again.',
      buttons: ['OK', 'View Technical Details…'],
    });
    expect(f.dialogs[0]?.detail).not.toContain('/tmp/Provon.zip');
    expect(f.dialogs[1]).toMatchObject({
      type: 'info',
      message: 'Technical Details',
      buttons: ['OK'],
    });
    expect(f.dialogs[1]?.detail).toContain('ENOSPC');
    expect(f.dialogs[1]?.detail).toContain('/tmp/Provon.zip');
  });

  it('deduplicates repeated failure reports for the same state object', async () => {
    const f = fixture();
    const failure: UpdateState = {
      phase: 'error',
      failedOperation: 'check',
      message: 'offline',
    };
    await Promise.all([f.prompts.reportFailure(failure), f.prompts.reportFailure(failure)]);
    await f.prompts.reportFailure(failure);
    expect(f.dialogs).toHaveLength(1);
  });

  it('does nothing while the application is quitting', async () => {
    const f = fixture();
    f.setQuitting(true);
    await f.prompts.checkForUpdates();
    expect(f.dialogs).toEqual([]);
    expect(f.check).not.toHaveBeenCalled();
  });
});

describe('updateFailureCopy', () => {
  it('classifies permission, busy and install failures without embedding diagnostics', () => {
    const permission = updateFailureCopy({
      phase: 'error',
      failedOperation: 'download',
      downloadFailure: 'permission',
      message: 'EACCES',
    });
    expect(permission).toMatchObject({
      message: 'The update could not be saved to disk.',
      detail: 'Check folder permissions, then choose Check for Updates to try again.',
      technicalDetails: 'EACCES',
    });
    expect(
      updateFailureCopy({
        phase: 'error',
        failedOperation: 'download',
        downloadFailure: 'busy',
      }),
    ).toMatchObject({
      message: expect.stringMatching(/in use/),
      detail:
        'Close the program using the update file, then choose Check for Updates to try again.',
    });
    expect(
      updateFailureCopy({ phase: 'error', failedOperation: 'install', message: 'boom' }),
    ).toEqual({
      message: 'The update could not be installed.',
      detail: 'Choose Check for Updates to try again.',
      technicalDetails: 'boom',
    });
  });

  it('maps typed failures to recovery guidance', () => {
    expect(
      updateFailureCopy({
        phase: 'error',
        failedOperation: 'install',
        preparationFailure: 'fullscreen-timeout',
        message: 'raw window failure',
      }),
    ).toMatchObject({
      message: 'The update could not be installed.',
      detail: 'Exit fullscreen and try again.',
      technicalDetails: 'raw window failure',
    });
    expect(
      updateFailureCopy({
        phase: 'error',
        failedOperation: 'check',
        checkFailure: 'unavailable',
        message: 'Updates are not available in this build of Provon.',
      }),
    ).toMatchObject({
      message: 'Could not check for updates.',
      detail: 'Updates are not available in this build of Provon.',
    });
    expect(
      updateFailureCopy({
        phase: 'error',
        failedOperation: 'check',
        message: 'net::ERR_INTERNET_DISCONNECTED',
      }),
    ).toMatchObject({
      message: 'Could not check for updates.',
      detail: 'Check your network connection and try again.',
    });
    expect(
      updateFailureCopy({
        phase: 'error',
        failedOperation: 'download',
        message: 'net::ERR_CONNECTION_RESET',
      }),
    ).toMatchObject({
      message: 'The update could not be downloaded.',
      detail: 'Check your network connection, then choose Check for Updates to try again.',
    });
  });
});
