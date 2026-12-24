import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { UpdateDialogOptions } from './update-dialog.js';
import { UpdatePreparationError } from './update-error.js';
import type { UpdateState } from './update-state.js';
import { createUpdatePrompts, updateFailureCopy } from './update-prompts.js';

interface PendingShow {
  readonly options: UpdateDialogOptions;
  readonly resolve: (value: { response: number }) => void;
}

function fixture(initial: UpdateState = { phase: 'idle' }) {
  let state: UpdateState = initial;
  const download = vi.fn(
    async (version: string): Promise<UpdateState> => ({ phase: 'ready', version }),
  );
  const install = vi.fn(
    async (version: string): Promise<UpdateState> => ({ phase: 'installing', version }),
  );
  const check = vi.fn(async (_manual?: boolean, _force?: boolean): Promise<UpdateState> => state);
  const dialogs: UpdateDialogOptions[] = [];
  const responses: Array<number | undefined> = [];
  let pendingChecking: PendingShow | undefined;
  let dialogOpen = false;
  const show = vi.fn((_parent: BrowserWindow | undefined, options: UpdateDialogOptions) => {
    dialogs.push(options);
    if (pendingChecking !== undefined) {
      const previous = pendingChecking;
      pendingChecking = undefined;
      dialogOpen = false;
      previous.resolve({ response: previous.options.cancelId ?? 0 });
    }
    if (options.message === 'Checking for updates…') {
      dialogOpen = true;
      return new Promise<{ response: number }>((resolve) => {
        pendingChecking = { options, resolve };
      });
    }
    const response = responses.shift() ?? options.cancelId ?? 0;
    return Promise.resolve({ response });
  });
  const focus = vi.fn();
  const dialog = {
    get isOpen() {
      return dialogOpen;
    },
    show,
    focus,
  };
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
    dialog,
    isQuitting: () => quitting,
  });
  return {
    prompts,
    download,
    install,
    check,
    dialogs,
    responses,
    focus,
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
    setDialogOpen(value: boolean) {
      dialogOpen = value;
    },
    dismissChecking() {
      const pending = pendingChecking;
      if (pending === undefined) throw new Error('No checking dialog is open.');
      pendingChecking = undefined;
      dialogOpen = false;
      pending.resolve({ response: pending.options.cancelId ?? 0 });
    },
  };
}

describe('update prompts', () => {
  it('shows a checking card and replaces it with the up-to-date card', async () => {
    const f = fixture();
    await f.prompts.checkForUpdates();
    expect(f.check).toHaveBeenCalledWith(true);
    expect(f.dialogs.map((dialog) => dialog.message)).toEqual([
      'Checking for updates…',
      'Provon is up to date',
    ]);
    expect(f.dialogs[0]).toMatchObject({
      title: 'Provon Update',
      buttons: ['Later'],
      cancelId: 0,
    });
    expect(f.dialogs[1]).toMatchObject({
      detail: 'Current version: 1.0.0',
      buttons: ['OK'],
      cancelId: 0,
    });
    expect(f.download).not.toHaveBeenCalled();
  });

  it('cancels waiting for a check when the user dismisses the checking card', async () => {
    const f = fixture();
    const pendingCheck = Promise.withResolvers<UpdateState>();
    f.check.mockImplementationOnce(() => pendingCheck.promise);
    const pending = f.prompts.checkForUpdates();
    expect(f.dialogs).toHaveLength(1);
    expect(f.dialogs[0]?.message).toBe('Checking for updates…');
    f.dismissChecking();
    await pending;
    expect(f.dialogs).toHaveLength(1);
    pendingCheck.resolve({ phase: 'idle' });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.dialogs).toHaveLength(1);
  });

  it('downloads only after confirmation and prompts for installation separately', async () => {
    const f = fixture({ phase: 'available', version: '1.1.0' });
    f.responses.push(0, 0);
    await f.prompts.checkForUpdates();
    expect(f.check).toHaveBeenCalledWith(true);
    expect(f.dialogs.map((dialog) => dialog.message)).toEqual([
      'Checking for updates…',
      'Provon 1.1.0 is available',
      'Version 1.1.0 is ready to install',
    ]);
    expect(f.dialogs[1]).toMatchObject({
      detail: 'Once the download is complete, you can install the update and restart the app.',
      buttons: ['Download Update'],
      cancelId: 1,
    });
    expect(f.dialogs[2]).toMatchObject({
      detail: 'Provon will close during the update and reopen automatically when it is complete.',
      buttons: ['Install and Restart'],
      cancelId: 1,
    });
    expect(f.download).toHaveBeenCalledWith('1.1.0');
    expect(f.install).toHaveBeenCalledWith('1.1.0');
    expect(f.ensureVisible).toHaveBeenCalled();
  });

  it('leaves the update available when the user closes the available card', async () => {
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
    expect(f.dialogs[0]?.message).toBe('Version 1.1.0 is ready to install');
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
      'Version 1.1.0 is ready to install',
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
      message: 'The update could not be installed.',
      detail: 'Choose Check for Updates to try again.',
      technicalDetails: 'second failure',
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

  it('shows a downloading status card when checked during an active download', async () => {
    const f = fixture({ phase: 'downloading', version: '1.1.0', percent: 42.9 });
    await f.prompts.checkForUpdates();
    expect(f.check).not.toHaveBeenCalled();
    expect(f.ensureVisible).toHaveBeenCalled();
    expect(f.dialogs[0]).toMatchObject({
      message: 'Downloading update',
      detail: 'The update is downloading in the background. You can continue using the app.',
      buttons: ['Close'],
      cancelId: 0,
    });
  });

  it('shows a verifying status card during verification', async () => {
    const f = fixture({ phase: 'verifying', version: '1.1.0' });
    await f.prompts.checkForUpdates();
    expect(f.dialogs[0]).toMatchObject({
      message: 'Verifying update files…',
      detail: '',
      buttons: ['Close'],
    });
  });

  it('focuses an already open update dialog instead of opening a duplicate', async () => {
    const f = fixture({ phase: 'downloading', version: '1.1.0', percent: 42.9 });
    f.setDialogOpen(true);
    await f.prompts.checkForUpdates();
    expect(f.focus).toHaveBeenCalledOnce();
    expect(f.dialogs).toEqual([]);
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
    expect(f.dialogs.map((dialog) => dialog.message)).toEqual([
      'Checking for updates…',
      'Provon 1.1.0 is available',
      'Provon 1.1.0 could not be downloaded because the disk is full.',
    ]);
    expect(f.dialogs[2]).toMatchObject({
      detail: 'Free up disk space, then choose Check for Updates to try again.',
      buttons: ['OK'],
      technicalDetails: 'disk full',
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
      message: 'The update could not be installed.',
      detail: 'Exit fullscreen and try again.',
      buttons: ['OK'],
      technicalDetails: 'Provon could not leave fullscreen. Exit fullscreen and try again.',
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
      message: 'Provon 1.1.0 could not be downloaded.',
      detail: 'Choose Check for Updates to try again.',
      technicalDetails: 'The selected update is no longer current.',
    });
  });

  it('keeps raw download diagnostics inside the collapsible technical details', async () => {
    const f = fixture();
    const failure: UpdateState = {
      phase: 'error',
      version: '1.1.0',
      failedOperation: 'download',
      downloadFailure: 'space',
      message: 'disk full',
      technicalDetails: 'ENOSPC\n/tmp/Provon.zip',
    };
    await f.prompts.reportFailure(failure);
    expect(f.dialogs).toHaveLength(1);
    expect(f.dialogs[0]).toMatchObject({
      message: 'Provon 1.1.0 could not be downloaded because the disk is full.',
      detail: 'Free up disk space, then choose Check for Updates to try again.',
      buttons: ['OK'],
    });
    expect(f.dialogs[0]?.detail).not.toContain('/tmp/Provon.zip');
    expect(f.dialogs[0]?.technicalDetails).toContain('ENOSPC');
    expect(f.dialogs[0]?.technicalDetails).toContain('/tmp/Provon.zip');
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
