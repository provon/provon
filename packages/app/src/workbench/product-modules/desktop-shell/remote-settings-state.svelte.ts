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
  }

  save(): Promise<void> {
    return this.#apply(() =>
      this.#bridge.save({
        workbenchUrl: this.workbenchUrl.trim(),
        apiUrl: this.apiUrl.trim(),
      }),
    );
  }

  reset(): Promise<void> {
    return this.#apply(() => this.#bridge.reset());
  }

  cancel(): void {
    if (!this.busy) void this.#bridge.close();
  }

  async #apply(action: () => ReturnType<RemoteSettingsShellBridge['save']>): Promise<void> {
    if (this.busy || this.#disposed) return;
    this.busy = true;
    this.error = '';
    let result;
    try {
      result = await action();
    } catch (error) {
      result = { ok: false as const, error: errorMessage(error) };
    }
    if (this.#disposed) return;
    this.busy = false;
    const next = remoteSettingsResultPresentation(result, this.current);
    if (next.close) {
      void this.#bridge.close();
      return;
    }
    this.error = next.error ?? '';
    if (result.ok) this.overrideNotice = remoteOverrideNotice(this.current);
  }
}
