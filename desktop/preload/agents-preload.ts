import { contextBridge, ipcRenderer } from 'electron';
import type { AgentShellBridge } from '@provon/app/desktop-shell/bridge';
import { installPreloadDocumentState, isLocalShellPath } from './chrome.ts';

installPreloadDocumentState('window');

if (isLocalShellPath('/agents')) {
  const bridge: AgentShellBridge = {
    getState: () => ipcRenderer.invoke('provon:agents:get'),
    connect: (agents, projectRef, profiles, editions) =>
      ipcRenderer.invoke('provon:agents:connect', { agents, projectRef, profiles, editions }),
    disconnect: (agents, projectRef, profiles, editions) =>
      ipcRenderer.invoke('provon:agents:disconnect', { agents, projectRef, profiles, editions }),
    onRefresh: (callback) => {
      const listener = (): void => callback();
      ipcRenderer.on('provon:agents:refresh', listener);
      return () => ipcRenderer.removeListener('provon:agents:refresh', listener);
    },
  };
  contextBridge.exposeInMainWorld('provonShellAgents', bridge);
}
