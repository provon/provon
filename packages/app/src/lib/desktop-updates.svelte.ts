import {
  getDesktopHost,
  type DesktopUpdateBridge,
  type DesktopUpdatePresentation,
} from './desktop-host';
import { updateIndicatorCopy } from './desktop-updates';

/** Owns one desktop update subscription shared by the sidebar indicator and collapsed badge. */
export class DesktopUpdateSource {
  presentation = $state<DesktopUpdatePresentation | undefined>(undefined);
  failed = $state(false);
  opening = $state(false);
  private live = true;
  private received = false;
  private openingOperation: symbol | undefined;
  private readonly unsubscribe: (() => void) | undefined;

  constructor(private readonly bridge: DesktopUpdateBridge) {
    this.unsubscribe = bridge.subscribe((presentation) => {
      if (!this.live) return;
      this.received = true;
      const previous = this.presentation;
      const startedDownload =
        presentation.phase === 'downloading' && previous?.phase !== 'downloading';
      if (startedDownload) this.openingOperation = undefined;
      this.presentation = presentation;
      this.failed = false;
      if (startedDownload) this.opening = false;
    });
    void bridge.status().then(
      (presentation) => {
        if (this.live && !this.received) this.presentation = presentation;
      },
      () => {
        if (this.live && !this.received) this.failed = true;
      },
    );
  }

  async open(): Promise<void> {
    if (!this.live || this.opening) return;
    const copy = updateIndicatorCopy(this);
    if (copy === null || copy.disabled) return;
    const operation = Symbol('desktop-update-open');
    this.openingOperation = operation;
    this.opening = true;
    try {
      await this.bridge.open();
      if (this.live && this.openingOperation === operation) this.failed = false;
    } catch {
      if (this.live && this.openingOperation === operation) this.failed = true;
    } finally {
      if (this.live && this.openingOperation === operation) {
        this.openingOperation = undefined;
        this.opening = false;
      }
    }
  }

  dispose(): void {
    this.live = false;
    this.unsubscribe?.();
  }
}

let source: DesktopUpdateSource | undefined;

export function desktopUpdateSource(): DesktopUpdateSource | undefined {
  if (typeof window === 'undefined') return undefined;
  if (source !== undefined) return source;
  const bridge = getDesktopHost()?.updates;
  if (bridge === undefined) return undefined;
  source = new DesktopUpdateSource(bridge);
  return source;
}
