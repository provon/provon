import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import electronUpdater, {
  type AppUpdater,
  type ProgressInfo,
  type UpdateCheckResult,
  type UpdateInfo,
} from 'electron-updater';
import { gt, valid } from 'semver';
import { downloadFailureDetails } from './update-error.js';
import { resolveUpdateHttpIdleTimeout, UpdateHttpExecutor } from './update-http.js';
import type { UpdateOperation, UpdateState } from './update-state.js';

/** Packaged builds read the feed embedded by electron-builder in app-update.yml. */
export function packagedUpdateSource(): boolean {
  return (
    app.isPackaged &&
    !process.defaultApp &&
    existsSync(join(process.resourcesPath, 'app-update.yml'))
  );
}

export interface UpdateCoordinatorOptions {
  readonly publish: (state: UpdateState) => UpdateState;
  /** Runs after the user confirms installation and before the installer takes over. */
  readonly beforeRestart: () => Promise<boolean>;
  readonly updater?: AppUpdater;
  readonly enabled?: () => boolean;
  readonly currentVersion?: () => string;
}

/**
 * Owns one electron-updater target: metadata checks never download, downloads
 * are user-authorized, and installation requires a separate confirmation.
 */
export class UpdateCoordinator {
  private current: UpdateState = { phase: 'idle' };
  private release:
    | { kind: 'none' }
    | { kind: 'checked' | 'downloaded' | 'handed-off'; version: string } = { kind: 'none' };
  private disposed = false;
  private cancellation: UpdateCheckResult['cancellationToken'];
  private checkOperation: Promise<UpdateState> | undefined;
  private downloadOperation: Promise<UpdateState> | undefined;
  private installOperation: Promise<UpdateState> | undefined;
  private readonly updater: AppUpdater;
  private readonly beforeRestart: () => Promise<boolean>;
  private readonly enabled: () => boolean;
  private readonly currentVersion: () => string;
  private readonly publish: (state: UpdateState) => UpdateState;

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.downloadOperation === undefined || this.downloaded) return;
    const percent = Math.min(100, Math.max(0, progress.percent));
    this.setState({
      phase: percent >= 100 ? 'verifying' : 'downloading',
      ...this.target(),
      percent,
    });
  };

  private readonly onDownloaded = (info: UpdateInfo): void => {
    if (this.downloadOperation === undefined || info.version !== this.candidate) return;
    this.release = { kind: 'downloaded', version: info.version };
  };

  private readonly onError = (error: Error): void => {
    // Check and download promises own their failures; installation can fail
    // asynchronously after quitAndInstall returns.
    if (this.current.phase === 'installing') {
      this.setState(this.failure(error, 'install'));
    }
  };

  constructor(options: UpdateCoordinatorOptions) {
    this.publish = options.publish;
    this.beforeRestart = options.beforeRestart;
    this.updater = options.updater ?? electronUpdater.autoUpdater;
    this.enabled = options.enabled ?? packagedUpdateSource;
    this.currentVersion = options.currentVersion ?? (() => app.getVersion());
    if (options.updater === undefined) {
      // electron-updater omits this internal transport field from its public declarations.
      const transportOwner = this.updater as AppUpdater & { httpExecutor: UpdateHttpExecutor };
      transportOwner.httpExecutor = new UpdateHttpExecutor(
        resolveUpdateHttpIdleTimeout(process.env),
        (authInfo, callback) => {
          this.updater.emit('login', authInfo, callback);
        },
      );
    }
    this.updater.autoDownload = false;
    this.updater.autoInstallOnAppQuit = false;
    this.updater.allowDowngrade = false;
    this.updater.allowPrerelease = false;
    this.updater.on('download-progress', this.onProgress);
    this.updater.on('update-downloaded', this.onDownloaded);
    this.updater.on('error', this.onError);
  }

  /** Latest observable state; the downloaded target stays main-process-owned. */
  get state(): UpdateState {
    return this.current;
  }

  /**
   * Check metadata without downloading, joining any current check.
   * @param manual Whether a failed check must be shown to the user.
   */
  async check(manual = false): Promise<UpdateState> {
    this.assertLive();
    if (
      this.downloadOperation !== undefined ||
      this.installOperation !== undefined ||
      this.downloaded
    ) {
      return this.current;
    }
    if (!manual && this.current.phase === 'error' && this.current.failedOperation === 'download') {
      return this.current;
    }
    this.checkOperation ??= Promise.resolve()
      .then(() => this.doCheck())
      .finally(() => {
        this.checkOperation = undefined;
      });
    const result = await this.checkOperation;
    if (manual && result.phase === 'error') this.setState(result);
    return result;
  }

  /** Download the checked target after explicit authorization; never installs. */
  async download(version: string): Promise<UpdateState> {
    this.assertLive();
    if (this.downloaded || this.installOperation !== undefined) return this.current;
    this.downloadOperation ??= Promise.resolve()
      .then(async () => {
        await this.checkOperation;
        this.assertLive();
        if (this.candidate === undefined) throw new Error('No checked update is available.');
        if (version !== this.candidate) {
          throw new Error('The selected update is no longer current.');
        }
        this.setState({ phase: 'downloading', version, percent: 0 });
        try {
          await this.updater.downloadUpdate(this.cancellation);
          if (this.disposed) return this.current;
          if (!this.downloaded) throw new Error('The update did not finish preparing.');
          return this.setState({ phase: 'ready', version });
        } catch (error) {
          if (this.disposed) return this.current;
          this.release = { kind: 'checked', version };
          return this.setState(this.failure(error, 'download'));
        }
      })
      .finally(() => {
        this.downloadOperation = undefined;
      });
    return this.downloadOperation;
  }

  /** Install a prepared target after a separate confirmation. */
  async install(version: string): Promise<UpdateState> {
    this.assertLive();
    if (!this.downloaded || this.downloadOperation !== undefined || version !== this.candidate) {
      throw new Error('The confirmed update is not ready to install.');
    }
    this.installOperation ??= Promise.resolve()
      .then(async () => {
        this.setState({ phase: 'installing', version });
        try {
          if (!(await this.beforeRestart())) return this.setState({ phase: 'ready', version });
          this.assertLive();
          this.release = { kind: 'handed-off', version };
          this.updater.quitAndInstall(true, true);
          return this.current;
        } catch (error) {
          if (this.current.phase === 'error' && this.current.failedOperation === 'install') {
            return this.current;
          }
          return this.setState(this.failure(error, 'install'));
        }
      })
      .finally(() => {
        this.installOperation = undefined;
      });
    return this.installOperation;
  }

  /** Remove listeners and stop pending operations from publishing after shutdown begins. */
  dispose(): void {
    this.disposed = true;
    this.updater.off('download-progress', this.onProgress);
    this.updater.off('update-downloaded', this.onDownloaded);
    void Promise.allSettled([
      this.checkOperation,
      this.downloadOperation,
      this.installOperation,
    ]).then(() => {
      this.updater.off('error', this.onError);
    });
  }

  private get candidate(): string | undefined {
    return this.release.kind === 'none' ? undefined : this.release.version;
  }

  private get downloaded(): boolean {
    return this.release.kind === 'downloaded' || this.release.kind === 'handed-off';
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('The update coordinator is disposed.');
  }

  private setState(state: UpdateState): UpdateState {
    if (!this.disposed) {
      this.current = state;
      this.publish(state);
    }
    return state;
  }

  private failure(error: unknown, failedOperation: UpdateOperation): UpdateState {
    return {
      phase: 'error',
      ...this.target(),
      failedOperation,
      message: error instanceof Error ? error.message : String(error),
      ...(failedOperation === 'download' ? downloadFailureDetails(error) : {}),
    };
  }

  private target(): { version?: string } {
    return this.candidate === undefined ? {} : { version: this.candidate };
  }

  private async doCheck(): Promise<UpdateState> {
    try {
      this.assertLive();
      if (!this.enabled()) {
        return {
          phase: 'error',
          failedOperation: 'check',
          checkFailure: 'unavailable',
          message: 'Updates are not available in this build of Provon.',
        };
      }
      const result = await this.updater.checkForUpdates();
      if (this.disposed) return this.current;
      if (result === null) throw new Error('The update feed returned no result.');
      this.cancellation = result.cancellationToken;
      const version = result.updateInfo.version;
      if (valid(version) === null) throw new Error('The update feed returned an invalid version.');
      this.release =
        result.isUpdateAvailable && gt(version, this.currentVersion())
          ? { kind: 'checked', version }
          : { kind: 'none' };
      return this.setState(
        this.candidate === undefined
          ? { phase: 'idle' }
          : { phase: 'available', version: this.candidate },
      );
    } catch (error) {
      if (this.disposed) return this.current;
      return this.failure(error, 'check');
    }
  }
}
