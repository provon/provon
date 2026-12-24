import { contextBridge, ipcRenderer } from 'electron';
import type { RemoteSettingsShellBridge } from '@provon/app/desktop-shell/bridge';
import { installPreloadDocumentState, isLocalShellPath } from './chrome.ts';

installPreloadDocumentState('window');

if (isLocalShellPath('/server')) {
  const bridge: RemoteSettingsShellBridge = {
    get: () => ipcRenderer.invoke('provon:remote:get'),
    save: (input) => ipcRenderer.invoke('provon:remote:save', input),
    reset: () => ipcRenderer.invoke('provon:remote:reset'),
    close: () => ipcRenderer.invoke('provon:remote:close'),
  };
  contextBridge.exposeInMainWorld('provonShellRemote', bridge);
}
