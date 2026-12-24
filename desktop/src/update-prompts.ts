import type { BrowserWindow } from 'electron';
import type { UpdateDialog, UpdateDialogOptions } from './update-dialog.js';
import type { UpdateCoordinator } from './update-coordinator.js';
import { UpdatePreparationError } from './update-error.js';
import { updateFailureKind } from './update-presentation.js';
import type { UpdateSchedule } from './update-schedule.js';
import type { UpdateState } from './update-state.js';

const DIALOG_TITLE = 'Provon Update';

export interface UpdatePromptDependencies {
  readonly coordinator: Pick<UpdateCoordinator, 'state' | 'download' | 'install'>;
  readonly schedule: Pick<UpdateSchedule, 'check'>;
  readonly currentVersion: () => string;
  readonly parentWindow: () => BrowserWindow | undefined;
  readonly prepareWindow: (window: BrowserWindow) => Promise<boolean>;
  readonly ensureVisible: () => void;
  readonly dialog: Pick<UpdateDialog, 'isOpen' | 'show' | 'focus'>;
  readonly isQuitting: () => boolean;
}

export interface UpdatePrompts {
  checkForUpdates(): Promise<void>;
  reportFailure(state: UpdateState): Promise<void>;
}

/**
 * User-facing summary and recovery guidance for classified update failures.
 * Raw updater messages and filesystem paths stay in technicalDetails.
 */
export function updateFailureCopy(state: UpdateState): {
  message: string;
  detail: string;
  technicalDetails: string;
} {
  const technicalDetails = [state.message, state.technicalDetails]
    .filter((value): value is string => Boolean(value))
    .join('\n\n');
  const kind = updateFailureKind(state);
  if (kind.startsWith('download')) {
    const version = state.version ? `Provon ${state.version}` : 'The update';
    const messages: Record<string, string> = {
      'download-space': `${version} could not be downloaded because the disk is full.`,
      'download-permission': `${version} could not be saved to disk.`,
      'download-busy': `${version} could not be downloaded because an update file is in use.`,
    };
    const details: Record<string, string> = {
      'download-space': 'Free up disk space, then choose Check for Updates to try again.',
      'download-permission':
        'Check folder permissions, then choose Check for Updates to try again.',
      'download-busy':
        'Close the program using the update file, then choose Check for Updates to try again.',
      'download-network':
        'Check your network connection, then choose Check for Updates to try again.',
    };
    return {
      message: messages[kind] ?? `${version} could not be downloaded.`,
      detail: details[kind] ?? 'Choose Check for Updates to try again.',
      technicalDetails,
    };
  }
  if (kind === 'install' || kind === 'install-network' || kind === 'fullscreen-timeout') {
    const details: Record<string, string> = {
      'fullscreen-timeout': 'Exit fullscreen and try again.',
      'install-network': 'Check your network connection and try again.',
    };
    return {
      message: 'The update could not be installed.',
      detail: details[kind] ?? 'Choose Check for Updates to try again.',
      technicalDetails,
    };
  }
  const details: Record<string, string> = {
    unavailable: 'Updates are not available in this build of Provon.',
    'check-network': 'Check your network connection and try again.',
  };
  return {
    message: 'Could not check for updates.',
    detail: details[kind] ?? 'Choose Check for Updates to try again.',
    technicalDetails,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createUpdatePrompts(deps: UpdatePromptDependencies): UpdatePrompts {
  let active: Promise<void> | undefined;
  let statusOpen: Promise<void> | undefined;
  const reportedFailures = new WeakMap<UpdateState, Promise<void>>();

  const ask = async (options: Omit<UpdateDialogOptions, 'title'>): Promise<number> => {
    const parent = deps.parentWindow();
    try {
      const result = await deps.dialog.show(parent && !parent.isDestroyed() ? parent : undefined, {
        title: DIALOG_TITLE,
        ...options,
      });
      return result.response;
    } catch (error) {
      console.warn('[desktop] update dialog unavailable:', errorMessage(error));
      return options.cancelId ?? 0;
    }
  };

  const reportFailure = (state: UpdateState): Promise<void> => {
    let shown = reportedFailures.get(state);
    if (shown === undefined) {
      const copy = updateFailureCopy(state);
      shown = ask({
        message: copy.message,
        detail: copy.detail,
        technicalDetails: copy.technicalDetails,
        buttons: ['OK'],
        cancelId: 0,
      }).then(() => {});
      reportedFailures.set(state, shown);
    }
    return shown;
  };

  const showDownloadStatus = (state: UpdateState): Promise<void> => {
    const verifying = state.phase === 'verifying';
    return ask({
      message: verifying ? 'Verifying update files…' : 'Downloading update',
      detail: verifying
        ? ''
        : 'The update is downloading in the background. You can continue using the app.',
      buttons: ['Close'],
      cancelId: 0,
    }).then(() => {});
  };

  const confirmInstall = async (version: string): Promise<void> => {
    deps.ensureVisible();
    const parent = deps.parentWindow();
    if (parent && !parent.isDestroyed()) {
      let prepared: boolean;
      try {
        prepared = await deps.prepareWindow(parent);
      } catch (error) {
        await reportFailure({
          phase: 'error',
          version,
          failedOperation: 'install',
          message: errorMessage(error),
          ...(error instanceof UpdatePreparationError ? { preparationFailure: error.kind } : {}),
        });
        return;
      }
      if (!prepared || deps.isQuitting()) return;
    }
    const response = await ask({
      message: `Version ${version} is ready to install`,
      detail: 'Provon will close during the update and reopen automatically when it is complete.',
      buttons: ['Install and Restart'],
      cancelId: 1,
    });
    if (response !== 0 || deps.isQuitting()) return;
    let result: UpdateState;
    try {
      result = await deps.coordinator.install(version);
    } catch (error) {
      await reportFailure({
        phase: 'error',
        version,
        failedOperation: 'install',
        message: errorMessage(error),
      });
      return;
    }
    if (result.phase === 'error' && result.failedOperation === 'install') {
      await reportFailure(result);
    }
  };

  const downloadAndConfirm = async (version: string): Promise<void> => {
    let result: UpdateState;
    try {
      result = await deps.coordinator.download(version);
    } catch (error) {
      await reportFailure({
        phase: 'error',
        version,
        failedOperation: 'download',
        message: errorMessage(error),
      });
      return;
    }
    if (deps.isQuitting()) return;
    if (result.phase === 'error' && result.failedOperation === 'download') {
      await reportFailure(result);
      return;
    }
    if (result.phase === 'ready' && result.version) await confirmInstall(result.version);
  };

  const runCheck = async (): Promise<void> => {
    const current = deps.coordinator.state;
    if (current.phase === 'installing') return;
    if (
      current.phase === 'ready' ||
      (current.phase === 'error' && current.failedOperation === 'install')
    ) {
      if (current.version) await confirmInstall(current.version);
      return;
    }
    deps.ensureVisible();
    const checking = ask({
      message: 'Checking for updates…',
      buttons: ['Later'],
      cancelId: 0,
    });
    const checkOutcome = deps.schedule.check(true).then(
      (state) => ({ kind: 'state' as const, state }),
      (error: unknown) => ({ kind: 'error' as const, error }),
    );
    const first = await Promise.race([
      checkOutcome,
      checking.then(() => ({ kind: 'cancelled' as const })),
    ]);
    if (first.kind === 'cancelled' || deps.isQuitting()) return;
    if (first.kind === 'error') {
      await reportFailure({
        phase: 'error',
        failedOperation: 'check',
        message: errorMessage(first.error),
      });
      return;
    }
    const result = first.state;
    if (result.phase === 'error') {
      await reportFailure(result);
      return;
    }
    if (result.phase === 'idle') {
      await ask({
        message: 'Provon is up to date',
        detail: `Current version: ${deps.currentVersion()}`,
        buttons: ['OK'],
        cancelId: 0,
      });
      return;
    }
    if (result.phase === 'available' && result.version) {
      const response = await ask({
        message: `Provon ${result.version} is available`,
        detail: 'Once the download is complete, you can install the update and restart the app.',
        buttons: ['Download Update'],
        cancelId: 1,
      });
      if (response !== 0 || deps.isQuitting()) return;
      await downloadAndConfirm(result.version);
      return;
    }
    if (result.phase === 'ready' && result.version) await confirmInstall(result.version);
  };

  const checkForUpdates = (): Promise<void> => {
    if (deps.isQuitting()) return Promise.resolve();
    const current = deps.coordinator.state;
    if (current.phase === 'downloading' || current.phase === 'verifying') {
      deps.ensureVisible();
      if (deps.dialog.isOpen) {
        deps.dialog.focus();
        return Promise.resolve();
      }
      statusOpen ??= showDownloadStatus(current).finally(() => {
        statusOpen = undefined;
      });
      return statusOpen;
    }
    if (active !== undefined) {
      if (deps.dialog.isOpen) deps.dialog.focus();
      return active;
    }
    active = runCheck()
      .catch(async (error: unknown) => {
        await reportFailure({
          phase: 'error',
          failedOperation: 'check',
          message: errorMessage(error),
        });
      })
      .finally(() => {
        active = undefined;
      });
    return active;
  };

  return { checkForUpdates, reportFailure };
}
