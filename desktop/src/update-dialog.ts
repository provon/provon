import {
  ipcMain,
  WebContentsView,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

export const UPDATE_DIALOG_IPC = {
  status: 'provon:update-dialog:status',
  changed: 'provon:update-dialog:changed',
  respond: 'provon:update-dialog:respond',
} as const;

/** Main-owned content rendered by the isolated update dialog document. */
export interface UpdateDialogView {
  readonly revision: number;
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: readonly string[];
  readonly cancelId: number;
  readonly closeLabel: string;
  readonly technicalDetails: string;
  readonly technicalDetailsLabel: string;
}

export interface UpdateDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
  readonly buttons: readonly string[];
  readonly cancelId?: number;
  readonly technicalDetails?: string;
  readonly signal?: AbortSignal;
}

export interface UpdateDialogResult {
  readonly response: number;
}

export interface UpdateDialog {
  readonly isOpen: boolean;
  show(
    parent: BrowserWindow | undefined,
    options: UpdateDialogOptions,
  ): Promise<UpdateDialogResult>;
  focus(): void;
  cancel(): void;
  dispose(): void;
}

interface UpdateDialogSurface {
  readonly webContents: WebContents;
  focus(): void;
  destroy(): void;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
}

interface ActiveDialog {
  readonly view: UpdateDialogView;
  readonly finish: (response: number, retain?: boolean) => void;
  readonly respond: (index: number) => void;
}

function createSurface(parent: BrowserWindow, preloadPath: string): UpdateDialogSurface {
  const view = new WebContentsView({
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  const contents = view.webContents;
  const resize = (): void => {
    const { width, height } = parent.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  const focus = (): void => {
    if (!parent.isDestroyed() && parent.isFocused() && !contents.isDestroyed()) contents.focus();
  };
  const block = (event: Electron.Event): void => {
    event.preventDefault();
    focus();
  };
  const destroy = (): void => {
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
  };
  const release = (): void => {
    parent.off('resize', resize);
    parent.off('enter-full-screen', resize);
    parent.off('leave-full-screen', resize);
    parent.off('focus', focus);
    parent.off('closed', destroy);
    try {
      parent.webContents.off('before-input-event', block);
    } catch {
      /* The owner's webContents may already be destroyed. */
    }
    if (!parent.isDestroyed()) {
      parent.contentView.removeChildView(view);
      if (parent.isFocused()) parent.webContents.focus();
    }
  };
  view.setBackgroundColor('#00000000');
  parent.contentView.addChildView(view);
  resize();
  parent.on('resize', resize);
  parent.on('enter-full-screen', resize);
  parent.on('leave-full-screen', resize);
  parent.on('focus', focus);
  parent.once('closed', destroy);
  parent.webContents.prependListener('before-input-event', block);
  contents.once('destroyed', release);
  contents.on('did-finish-load', focus);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return {
    webContents: contents,
    focus,
    destroy,
    isDestroyed: () => contents.isDestroyed(),
    loadURL: (url) => contents.loadURL(url),
  };
}

class UpdateDialogController implements UpdateDialog {
  private disposed = false;
  private revision = 0;
  private surface: UpdateDialogSurface | undefined;
  private parent: BrowserWindow | undefined;
  private loaded = false;
  private closing: ReturnType<typeof setTimeout> | undefined;
  private active: ActiveDialog | undefined;

  constructor(
    private readonly page: string,
    private readonly preload: string,
  ) {
    ipcMain.handle(UPDATE_DIALOG_IPC.status, (event) => {
      this.assertOwned(event);
      return this.active?.view ?? null;
    });
    ipcMain.handle(UPDATE_DIALOG_IPC.respond, (event, revision: unknown, index: unknown) => {
      this.assertOwned(event);
      const active = this.active;
      if (active === undefined || revision !== active.view.revision) {
        throw new Error('Update dialog response is stale.');
      }
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        (index !== active.view.cancelId && (index < 0 || index >= active.view.buttons.length))
      ) {
        throw new Error('Update dialog response is invalid.');
      }
      active.respond(index);
    });
  }

  get isOpen(): boolean {
    return this.active !== undefined;
  }

  focus(): void {
    if (this.active === undefined || this.parent?.isDestroyed() !== false) return;
    this.parent.focus();
    this.surface?.focus();
  }

  show(
    parent: BrowserWindow | undefined,
    options: UpdateDialogOptions,
  ): Promise<UpdateDialogResult> {
    const buttons = options.buttons;
    const cancelId = options.cancelId ?? Math.max(0, buttons.length - 1);
    if (
      this.disposed ||
      options.signal?.aborted === true ||
      parent === undefined ||
      parent.isDestroyed()
    ) {
      return Promise.resolve({ response: cancelId });
    }
    if (this.parent !== parent) {
      this.cancel();
      this.closeSurface();
    }
    this.active?.finish(this.active.view.cancelId, true);
    clearTimeout(this.closing);
    this.closing = undefined;
    const existing = this.surface;
    const surface = existing ?? this.createSurface(parent);
    this.parent = parent;
    const view: UpdateDialogView = {
      revision: ++this.revision,
      title: options.title,
      message: options.message,
      detail: options.detail ?? '',
      buttons,
      cancelId,
      closeLabel: 'Close',
      technicalDetails: options.technicalDetails ?? '',
      technicalDetailsLabel: 'View technical details',
    };
    return new Promise<UpdateDialogResult>((resolve) => {
      const abort = (): void => {
        finish(cancelId);
      };
      const finish = (response: number, retain = false): void => {
        if (this.active?.view !== view) return;
        this.active = undefined;
        options.signal?.removeEventListener('abort', abort);
        if (!retain && this.surface !== undefined && !this.surface.isDestroyed()) {
          this.surface.webContents.send(UPDATE_DIALOG_IPC.changed, null);
          this.closing = setTimeout(() => {
            this.closeSurface();
          }, 150);
        }
        resolve({ response });
      };
      const respond = (index: number): void => {
        finish(index);
      };
      this.active = { view, finish, respond };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (existing !== undefined && this.loaded && !surface.isDestroyed()) {
        surface.webContents.send(UPDATE_DIALOG_IPC.changed, view);
        this.focus();
      }
    });
  }

  cancel(): void {
    this.active?.finish(this.active.view.cancelId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeSurface();
    ipcMain.removeHandler(UPDATE_DIALOG_IPC.status);
    ipcMain.removeHandler(UPDATE_DIALOG_IPC.respond);
  }

  private createSurface(parent: BrowserWindow): UpdateDialogSurface {
    const surface = createSurface(parent, this.preload);
    this.surface = surface;
    this.loaded = false;
    const fail = (): void => {
      if (this.surface !== surface) return;
      this.cancel();
      this.closeSurface();
    };
    surface.webContents.once('destroyed', () => {
      if (this.surface !== surface) return;
      this.surface = undefined;
      this.parent = undefined;
      this.loaded = false;
      this.active?.finish(this.active.view.cancelId);
    });
    surface.webContents.once('render-process-gone', fail);
    surface.webContents.once('preload-error', fail);
    surface.webContents.on('will-navigate', (event, url) => {
      if (url !== this.page) event.preventDefault();
    });
    surface.webContents.on('will-redirect', (event) => {
      event.preventDefault();
    });
    surface.webContents.on('did-finish-load', () => {
      if (this.surface !== surface) return;
      this.loaded = true;
      // A show() call while the page was loading could not push its view;
      // deliver the current one now that the renderer is listening.
      if (this.active && !surface.isDestroyed()) {
        surface.webContents.send(UPDATE_DIALOG_IPC.changed, this.active.view);
      }
      surface.focus();
    });
    void surface.loadURL(this.page).catch(fail);
    return surface;
  }

  private closeSurface(): void {
    clearTimeout(this.closing);
    this.closing = undefined;
    const surface = this.surface;
    this.surface = undefined;
    this.parent = undefined;
    this.loaded = false;
    if (surface === undefined) return;
    this.active?.finish(this.active.view.cancelId);
    surface.destroy();
  }

  private assertOwned(event: IpcMainInvokeEvent): void {
    const surface = this.surface;
    if (
      surface === undefined ||
      event.sender !== surface.webContents ||
      event.senderFrame !== surface.webContents.mainFrame ||
      event.senderFrame.url !== this.page
    ) {
      throw new Error('Update dialog request was rejected.');
    }
  }
}

export function createUpdateDialog(options: {
  readonly pageUrl: string;
  readonly preloadPath: string;
}): UpdateDialog {
  return new UpdateDialogController(options.pageUrl, options.preloadPath);
}
