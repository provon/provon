import { contextBridge, ipcRenderer } from 'electron';
import type { AgentConnectionsBridge } from '@provon/app/desktop-agents/connections';
import type { AuthShellBridge } from '@provon/app/desktop-shell/bridge';
import { installPreloadDocumentState, isLocalShellPath } from './chrome.ts';

const workbenchArgument = process.argv.find((entry) =>
  entry.startsWith('--provon-workbench-origin='),
);
const workbench = workbenchArgument
  ? workbenchArgument.slice('--provon-workbench-origin='.length)
  : null;
const hostedWorkbench =
  window.location.protocol !== 'provon-shell:' &&
  window.location.protocol !== 'file:' &&
  workbench !== null &&
  window.location.origin === workbench &&
  (process as NodeJS.Process & { isMainFrame?: boolean }).isMainFrame !== false;

installPreloadDocumentState('main-window');

if (isLocalShellPath('/browser-sign-in')) {
  const bridge: AuthShellBridge = {
    getState: () => ipcRenderer.invoke('provon:auth:state'),
    retry: () => ipcRenderer.invoke('provon:auth:retry'),
    back: () => ipcRenderer.invoke('provon:auth:back'),
    copyLink: () => ipcRenderer.invoke('provon:auth:copy-link'),
    onStatus: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        status: Parameters<typeof callback>[0],
      ) => callback(status);
      ipcRenderer.on('provon:auth:status', listener);
      return () => ipcRenderer.removeListener('provon:auth:status', listener);
    },
  };
  contextBridge.exposeInMainWorld('provonShellAuth', bridge);
} else if (hostedWorkbench) {
  const agentManager: AgentConnectionsBridge = {
    getState: (organizationRef) =>
      ipcRenderer.invoke('provon:agents:get', { organizationRef: organizationRef ?? null }),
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
  contextBridge.exposeInMainWorld('provonDesktop', {
    platform: process.platform,
    openAgentManager: (organizationId?: string) =>
      ipcRenderer.invoke(
        'provon:agents:open',
        typeof organizationId === 'string' && organizationId.trim()
          ? { organizationRef: organizationId.trim() }
          : undefined,
      ),
    agentConnections: async () => {
      const result = await ipcRenderer.invoke('provon:agents:connections');
      if (!result || result.ok !== true) {
        throw new Error((result && result.error) || 'Unable to read local agent connections.');
      }
      return result.agents;
    },
    onAgentConnectionsChanged: (callback: (agents: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, agents: unknown) => callback(agents);
      ipcRenderer.on('provon:agents:connections-changed', listener);
      return () => ipcRenderer.removeListener('provon:agents:connections-changed', listener);
    },
    agentManager,
    taskRunner: {
      device: async () => {
        const result = await ipcRenderer.invoke('provon:runner:device');
        if (!result || result.ok !== true) {
          throw new Error(
            (result && result.error) || 'Unable to read the local task runner device.',
          );
        }
        return {
          deviceId: typeof result.deviceId === 'string' ? result.deviceId : null,
          deviceName: typeof result.deviceName === 'string' ? result.deviceName : null,
        };
      },
      start: async () => {
        const result = await ipcRenderer.invoke('provon:runner:start');
        if (!result || result.ok !== true) {
          throw new Error((result && result.error) || 'Unable to start the local task runner.');
        }
      },
      stop: async () => {
        const result = await ipcRenderer.invoke('provon:runner:stop');
        if (!result || result.ok !== true) {
          throw new Error((result && result.error) || 'Unable to stop the local task runner.');
        }
      },
    },
    sourceFolders: {
      pick: async () => {
        const result = await ipcRenderer.invoke('provon:source-folders:pick');
        if (!result || result.ok !== true) {
          throw new Error((result && result.error) || 'Unable to open the folder picker.');
        }
        return Array.isArray(result.paths) ? result.paths : [];
      },
    },
    signInWithProvider: async (
      providerId: string,
      callbackUrl?: string,
      options?: { email?: string; providerName?: string },
    ) => {
      const result = await ipcRenderer.invoke('provon:auth:provider', {
        providerId,
        callbackUrl,
        ...(options && typeof options === 'object'
          ? { email: options.email, providerName: options.providerName }
          : {}),
      });
      if (!result || result.ok !== true) {
        throw new Error((result && result.error) || 'Unable to start sign in.');
      }
    },
    connectProvider: async (providerId: string) => {
      const result = await ipcRenderer.invoke('provon:auth:connect-provider', { providerId });
      if (!result || result.ok !== true) {
        throw new Error((result && result.error) || 'Unable to open your browser.');
      }
    },
    prepareSignOut: async () => {
      const result = await ipcRenderer.invoke('provon:auth:signout-prepare');
      if (!result || result.ok !== true) {
        if (result && result.cancelled) return false;
        throw new Error((result && result.error) || 'Unable to prepare sign out.');
      }
      return true;
    },
    updates: {
      status: () => ipcRenderer.invoke('provon:updates:status'),
      open: () => ipcRenderer.invoke('provon:updates:open'),
      subscribe: (callback: (presentation: unknown) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, presentation: unknown) =>
          callback(presentation);
        ipcRenderer.on('provon:updates:presentation', listener);
        return () => ipcRenderer.removeListener('provon:updates:presentation', listener);
      },
    },
  });
}
