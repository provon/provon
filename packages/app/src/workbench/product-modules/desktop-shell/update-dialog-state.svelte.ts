import {
  desktopShellBridge,
  type UpdateDialogShellBridge,
  type UpdateDialogViewData,
} from '$lib/desktop-shell/bridge';

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), details:not([hidden]) > summary, details[open]:not([hidden]) > pre';

export class UpdateDialogModel {
  view = $state<UpdateDialogViewData | null>(null);
  visible = $state(false);

  #responding = false;
  #received = false;
  #disposed = false;
  readonly #bridge: UpdateDialogShellBridge;
  readonly #unsubscribe: () => void;

  constructor(bridge: UpdateDialogShellBridge = desktopShellBridge('provonShellUpdate')) {
    this.#bridge = bridge;
    this.#unsubscribe = bridge.subscribe((next) => {
      this.#received = true;
      this.#apply(next);
    });
    void bridge.status().then(
      (initial) => {
        if (!this.#disposed && !this.#received) this.#apply(initial);
      },
      () => {},
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe();
  }

  respond(index: number): void {
    if (this.#responding || this.view === null || this.#disposed) return;
    this.#responding = true;
    void this.#bridge.respond(this.view.revision, index).catch(() => {
      if (!this.#disposed) this.#responding = false;
    });
  }

  handleKeydown(event: KeyboardEvent, dialog: HTMLElement | null): void {
    const current = this.view;
    if (current === null) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.respond(current.cancelId);
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = dialog
      ? Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      : [];
    const currentIndex = controls.indexOf(document.activeElement as HTMLElement);
    if (controls.length === 0) {
      event.preventDefault();
      return;
    }
    const nextIndex = event.shiftKey
      ? currentIndex < 0
        ? controls.length - 1
        : (currentIndex - 1 + controls.length) % controls.length
      : currentIndex < 0
        ? 0
        : (currentIndex + 1) % controls.length;
    event.preventDefault();
    controls[nextIndex]?.focus();
  }

  #apply(incoming: UpdateDialogViewData | null): void {
    if (incoming === null) {
      this.#responding = true;
      this.visible = false;
      return;
    }
    if (this.view !== null && incoming.revision <= this.view.revision) return;
    this.#responding = false;
    this.view = incoming;
    this.visible = true;
  }
}
