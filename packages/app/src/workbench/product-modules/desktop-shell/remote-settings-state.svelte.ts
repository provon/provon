import {
  desktopShellBridge,
  type RemoteSettingsShellBridge,
  type ShellRemoteSettingsState,
} from '$lib/desktop-shell/bridge';
import { remoteOverrideNotice, remoteSettingsResultPresentation } from './remote-settings-view';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class RemoteSettingsModel {
  current = $state<ShellRemoteSettingsState | null>(null);
  workbenchUrl = $state('');
  apiUrl = $state('');
  busy = $state(false);
  error = $state('');
  notice = $state('');
  overrideNotice = $state<string | null>(null);

  #disposed = false;
  readonly #bridge: RemoteSettingsShellBridge;

  constructor(bridge: RemoteSettingsShellBridge = desktopShellBridge('provonShellRemote')) {
    this.#bridge = bridge;
    void this.load();
  }

  dispose(): void {
    this.#disposed = true;
  }

  async load(): Promise<void> {
    let result;
    try {
      result = await this.#bridge.get();
    } catch (error) {
      result = { ok: false as const, error: errorMessage(error) };
    }
    if (this.#disposed) return;
    if (!result.ok) {
      this.error = result.error || 'Could not load server settings.';
      return;
    }
    this.current = result.state;
    this.workbenchUrl = result.state.saved.workbenchUrl || '';
    this.apiUrl = result.state.saved.apiUrl || '';
    this.overrideNotice = remoteOverrideNotice(result.state);
    this.error = '';
  }

  save(): Promise<void> {
    return this.#apply(
      () =>
        this.#bridge.save({
          workbenchUrl: this.workbenchUrl.trim(),
          apiUrl: this.apiUrl.trim(),
        }),
      'Server settings saved.',
    );
  }

  reset(): Promise<void> {
    return this.#apply(() => this.#bridge.reset(), 'Reset to defaults.');
  }

  cancel(): void {
    if (!this.busy) void this.#bridge.close();
  }

  async #apply(
    action: () => ReturnType<RemoteSettingsShellBridge['save']>,
    successNotice: string,
  ): Promise<void> {
    if (this.busy || this.#disposed) return;
    this.busy = true;
    this.error = '';
    this.notice = '';
    let result;
    try {
      result = await action();
    } catch (error) {
      result = { ok: false as const, error: errorMessage(error) };
    }
    if (this.#disposed) return;
    const next = remoteSettingsResultPresentation(result, this.current);
    if (next.close) {
      this.busy = false;
      void this.#bridge.close();
      return;
    }
    if (next.error) {
      this.busy = false;
      this.error = next.error;
      return;
    }
    if (result.ok) {
      await this.load();
      if (!this.#disposed) {
        this.notice = result.applied
          ? successNotice
          : `${successNotice} Saved settings apply when the override is removed.`;
      }
    }
    if (!this.#disposed) this.busy = false;
  }
}
