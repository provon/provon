import type { BrowserWindow, MessageBoxOptions } from 'electron';
import type { UpdateCoordinator } from './update-coordinator.js';
import { UpdatePreparationError } from './update-error.js';
import type { UpdateSchedule } from './update-schedule.js';
import type { UpdateState } from './update-state.js';

const NETWORK_FAILURE =
  /\b(?:ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ETIMEDOUT)\b/u;

export interface UpdatePromptDependencies {
  readonly coordinator: Pick<UpdateCoordinator, 'state' | 'download' | 'install'>;
  readonly schedule: Pick<UpdateSchedule, 'check'>;
  readonly currentVersion: () => string;
  readonly parentWindow: () => BrowserWindow | undefined;
  readonly prepareWindow: (window: BrowserWindow) => Promise<boolean>;
  readonly ensureVisible: () => void;
  readonly showMessageBox: (
    window: BrowserWindow | undefined,
    options: MessageBoxOptions,
  ) => Promise<{ response: number }>;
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
  const network = NETWORK_FAILURE.test(state.message ?? '');
  if (state.failedOperation === 'download') {
    const version = state.version ? `Provon ${state.version}` : 'The update';
    const message =
      state.downloadFailure === 'space'
        ? `${version} could not be downloaded because the disk is full.`
        : state.downloadFailure === 'permission'
          ? `${version} could not be saved to disk.`
          : state.downloadFailure === 'busy'
            ? `${version} could not be downloaded because an update file is in use.`
            : `${version} could not be downloaded.`;
    const detail =
      state.downloadFailure === 'space'
        ? 'Free up disk space, then choose Check for Updates to try again.'
        : state.downloadFailure === 'permission'
          ? 'Check folder permissions, then choose Check for Updates to try again.'
          : state.downloadFailure === 'busy'
            ? 'Close the program using the update file, then choose Check for Updates to try again.'
            : network
              ? 'Check your network connection, then choose Check for Updates to try again.'
              : 'Choose Check for Updates to try again.';
    return { message, detail, technicalDetails };
  }
  if (state.failedOperation === 'install') {
    const detail =
      state.preparationFailure === 'fullscreen-timeout'
        ? 'Exit fullscreen and try again.'
        : network
          ? 'Check your network connection and try again.'
          : 'Choose Check for Updates to try again.';
    return { message: 'The update could not be installed.', detail, technicalDetails };
  }
  const detail =
    state.checkFailure === 'unavailable'
      ? 'Updates are not available in this build of Provon.'
      : network
        ? 'Check your network connection and try again.'
        : 'Choose Check for Updates to try again.';
  return { message: 'Could not check for updates.', detail, technicalDetails };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createUpdatePrompts(deps: UpdatePromptDependencies): UpdatePrompts {
  let active: Promise<void> | undefined;
  let statusOpen: Promise<void> | undefined;
  const reportedFailures = new WeakMap<UpdateState, Promise<void>>();

  const ask = async (options: MessageBoxOptions): Promise<{ response: number }> => {
    const parent = deps.parentWindow();
    try {
      return await deps.showMessageBox(
        parent && !parent.isDestroyed() ? parent : undefined,
        options,
      );
    } catch (error) {
      console.warn('[desktop] update dialog unavailable:', errorMessage(error));
      return { response: options.cancelId ?? 0 };
    }
  };

  const showTechnicalDetails = (technicalDetails: string): Promise<void> =>
    ask({
      type: 'info',
      title: 'Software Update',
      message: 'Technical Details',
      detail: technicalDetails,
      buttons: ['OK'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).then(() => {});

  const reportFailure = (state: UpdateState): Promise<void> => {
    let shown = reportedFailures.get(state);
    if (shown === undefined) {
      const copy = updateFailureCopy(state);
      shown = ask({
        type: 'error',
        title: 'Software Update',
        message: copy.message,
        detail: copy.detail,
        buttons: copy.technicalDetails ? ['OK', 'View Technical Details…'] : ['OK'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      }).then(async ({ response }) => {
        if (response === 1 && copy.technicalDetails) {
          await showTechnicalDetails(copy.technicalDetails);
        }
      });
      reportedFailures.set(state, shown);
    }
    return shown;
  };

  const showDownloadStatus = (state: UpdateState): Promise<void> => {
    const version = state.version ? `Provon ${state.version}` : 'the update';
    const verifying = state.phase === 'verifying';
    const percent =
      state.phase === 'downloading' && state.percent !== undefined
        ? Math.floor(Math.min(100, Math.max(0, state.percent)))
        : undefined;
    const detail = verifying
      ? 'Provon is checking the downloaded update before installation.'
      : percent !== undefined
        ? `${percent}% downloaded. Provon stays usable while the update downloads and asks before restarting.`
        : 'Provon stays usable while the update downloads and asks before restarting.';
    return ask({
      type: 'info',
      title: 'Software Update',
      message: verifying ? `Verifying ${version}…` : `Downloading ${version}…`,
      detail,
      buttons: ['Close'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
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
    const { response } = await ask({
      type: 'info',
      title: 'Software Update',
      message: `Restart to update Provon to ${version}?`,
      detail:
        'Provon will quit and reopen to finish installing the update. Save any work in progress before continuing.',
      buttons: ['Restart and Install', 'Later'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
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
    if (statusOpen !== undefined) await statusOpen;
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
    const result = await deps.schedule.check(true);
    if (deps.isQuitting()) return;
    if (result.phase === 'error') {
      await reportFailure(result);
      return;
    }
    if (result.phase === 'idle') {
      await ask({
        type: 'info',
        title: 'Software Update',
        message: 'Provon is up to date.',
        detail: `You are running Provon ${deps.currentVersion()}, the latest version available.`,
        buttons: ['OK'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return;
    }
    if (result.phase === 'available' && result.version) {
      const { response } = await ask({
        type: 'info',
        title: 'Software Update',
        message: `Provon ${result.version} is available.`,
        detail:
          'Download the update now? Provon stays usable while it downloads and asks again before restarting to install.',
        buttons: ['Download Update', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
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
      statusOpen ??= showDownloadStatus(current).finally(() => {
        statusOpen = undefined;
      });
      return statusOpen;
    }
    if (active !== undefined) return active;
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
