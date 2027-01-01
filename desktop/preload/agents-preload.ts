import { contextBridge, ipcRenderer } from 'electron';
import type { AgentConnectionsBridge } from '@provon/app/desktop-agents/connections';
import { installPreloadDocumentState, isLocalShellPath } from './chrome.ts';

installPreloadDocumentState('window');

if (isLocalShellPath('/agents')) {
  const bridge: AgentConnectionsBridge = {
    getState: () => ipcRenderer.invoke('provon:agents:get'),
    connect: (agents, organizationRef, profiles, editions) =>
      ipcRenderer.invoke('provon:agents:connect', {
        agents,
        organizationRef,
        profiles,
        editions,
      }),
    disconnect: (agents, organizationRef, profiles, editions) =>
      ipcRenderer.invoke('provon:agents:disconnect', {
        agents,
        organizationRef,
        profiles,
        editions,
      }),
    onRefresh: (callback) => {
      const listener = (): void => callback();
      ipcRenderer.on('provon:agents:refresh', listener);
      return () => ipcRenderer.removeListener('provon:agents:refresh', listener);
    },
  };
  contextBridge.exposeInMainWorld('provonShellAgents', bridge);
}
