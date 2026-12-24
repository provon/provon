import { contextBridge, ipcRenderer } from 'electron';
import type {
  UpdateDialogShellBridge,
  UpdateDialogViewData,
} from '@provon/app/desktop-shell/bridge';
import { installPreloadDocumentState, isLocalShellPath } from './chrome.ts';

installPreloadDocumentState('overlay');

if (isLocalShellPath('/update')) {
  const bridge: UpdateDialogShellBridge = {
    status: () => ipcRenderer.invoke('provon:update-dialog:status'),
    respond: (revision: number, index: number) =>
      ipcRenderer.invoke('provon:update-dialog:respond', revision, index),
    subscribe: (listener: (view: UpdateDialogViewData | null) => void) => {
      const receive = (
        _event: Electron.IpcRendererEvent,
        view: UpdateDialogViewData | null,
      ): void => {
        listener(view);
      };
      ipcRenderer.on('provon:update-dialog:changed', receive);
      return () => {
        ipcRenderer.removeListener('provon:update-dialog:changed', receive);
      };
    },
  };
  contextBridge.exposeInMainWorld('provonShellUpdate', bridge);
}
