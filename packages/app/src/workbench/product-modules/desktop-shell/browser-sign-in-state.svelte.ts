import {
  desktopShellBridge,
  normalizeShellAuthStatus,
  type AuthShellBridge,
  type ShellAuthStatus,
} from '$lib/desktop-shell/bridge';
import { browserSignInPresentation, COPY_LINK_LABEL } from './browser-sign-in-view';

export class BrowserSignInModel {
  status = $state<ShellAuthStatus>({ state: 'waiting' });
  retryBusy = $state(false);
  backBusy = $state(false);
  copyBusy = $state(false);
  copyLabel = $state(COPY_LINK_LABEL);
  presentation = $derived(browserSignInPresentation(this.status));

  #receivedPush = false;
  #copyTimer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;
  readonly #bridge: AuthShellBridge;
  readonly #unsubscribe: () => void;

  constructor(bridge: AuthShellBridge = desktopShellBridge('provonShellAuth')) {
    this.#bridge = bridge;
    this.#unsubscribe = bridge.onStatus((next) => {
      this.#receivedPush = true;
      this.#apply(next);
    });
    void bridge.getState().then(
      (initial) => {
        if (!this.#disposed && !this.#receivedPush) this.#apply(initial);
      },
      () => {
        if (!this.#disposed && !this.#receivedPush) this.#apply({ state: 'waiting' });
      },
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe();
    if (this.#copyTimer !== undefined) clearTimeout(this.#copyTimer);
  }

  async retry(): Promise<void> {
    if (this.retryBusy) return;
    this.retryBusy = true;
    try {
      await this.#bridge.retry();
    } catch {
      // Status push surfaces failures; keep the button usable.
    } finally {
      if (!this.#disposed) this.retryBusy = false;
    }
  }

  async back(): Promise<void> {
    if (this.backBusy) return;
    this.backBusy = true;
    try {
      await this.#bridge.back();
    } catch {
      // Ignore bridge failure so the page stays interactive.
    } finally {
      if (!this.#disposed) this.backBusy = false;
    }
  }

  async copyLink(): Promise<void> {
    if (this.copyBusy) return;
    this.copyBusy = true;
    try {
      const result = await this.#bridge.copyLink();
      if (this.#disposed) return;
      this.copyLabel = result?.ok ? 'Link copied' : 'Could not copy link';
    } catch {
      if (this.#disposed) return;
      this.copyLabel = 'Could not copy link';
    } finally {
      if (!this.#disposed) {
        this.copyBusy = false;
        if (this.#copyTimer !== undefined) clearTimeout(this.#copyTimer);
        this.#copyTimer = setTimeout(() => {
          if (!this.#disposed && this.presentation.showFallback) {
            this.copyLabel = COPY_LINK_LABEL;
          }
        }, 2000);
      }
    }
  }

  #apply(value: unknown): void {
    this.status = normalizeShellAuthStatus(value);
    this.copyLabel = COPY_LINK_LABEL;
  }
}
