const { contextBridge, ipcRenderer } = require('electron');

const WORKBENCH_ORIGIN_ARGUMENT = '--provon-workbench-origin=';
const FRAME_INSETS_ARGUMENT = '--provon-frame-insets=';
const THEME_SOURCE_KEY = 'mode-watcher-mode';
const THEME_SOURCES = new Set(['light', 'dark', 'system']);

function workbenchOrigin() {
  const argument = process.argv.find((entry) => entry.startsWith(WORKBENCH_ORIGIN_ARGUMENT));
  return argument ? argument.slice(WORKBENCH_ORIGIN_ARGUMENT.length) : null;
}

// The main process owns the native frame geometry and hands the CSS-relevant
// insets to every window; pages consume them as custom properties instead of
// hard-coding platform metrics.
function frameInsets() {
  const argument = process.argv.find((entry) => entry.startsWith(FRAME_INSETS_ARGUMENT));
  if (!argument) return null;
  try {
    const parsed = JSON.parse(argument.slice(FRAME_INSETS_ARGUMENT.length));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

const workbench = workbenchOrigin();
const frame = frameInsets();
const hostedWorkbench =
  window.location.protocol !== 'file:' &&
  workbench !== null &&
  window.location.origin === workbench &&
  process.isMainFrame !== false;

function applyFrameInsets(fullscreen) {
  const root = document.documentElement;
  if (root === null || frame === null) return;
  const px = (value) => `${fullscreen ? 0 : Number(value) || 0}px`;
  root.style.setProperty('--provon-titlebar-height', px(frame.titlebar));
  root.style.setProperty('--provon-frame-inset-top', px(frame.top));
  root.style.setProperty('--provon-frame-inset-leading', px(frame.leading));
  root.style.setProperty('--provon-frame-chrome-bottom', px(frame.chromeBottom));
}

// The shared Workbench CSS scopes desktop-only rules through `data-platform`
// and drops the traffic-light clearance through `data-fullscreen`.
function markDocument() {
  const root = document.documentElement;
  if (root === null) return;
  root.dataset.platform = process.platform;
  applyFrameInsets(false);
}

function syncFullscreen(fullscreen) {
  const root = document.documentElement;
  if (root === null) return;
  if (fullscreen) root.dataset.fullscreen = 'true';
  else delete root.dataset.fullscreen;
  applyFrameInsets(fullscreen);
}

function resolvedDark() {
  const root = document.documentElement;
  if (root === null) return null;
  const scheme = root.style.colorScheme;
  if (scheme === 'dark') return true;
  if (scheme === 'light') return false;
  if (root.classList.contains('dark')) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

let lastAppearance = null;
let lastThemeSource = null;

// Native window surfaces follow the page's resolved color scheme (mode-watcher
// writes `html.style.colorScheme` and the dark class; shell pages follow the OS).
function reportAppearance() {
  const dark = resolvedDark();
  if (dark === null) return;
  const appearance = dark ? 'dark' : 'light';
  if (appearance === lastAppearance) return;
  lastAppearance = appearance;
  ipcRenderer.send('provon:window:appearance', appearance);
}

// The Workbench's stored mode preference drives native chrome (traffic lights,
// menus) so it matches the in-page theme instead of the OS appearance.
function reportThemeSource() {
  if (!hostedWorkbench) return;
  let source = null;
  try {
    source = window.localStorage.getItem(THEME_SOURCE_KEY);
  } catch {
    /* Storage can be unavailable; fall back to the system theme. */
  }
  if (!THEME_SOURCES.has(source)) source = 'system';
  if (source === lastThemeSource) return;
  lastThemeSource = source;
  ipcRenderer.send('provon:window:theme-source', source);
}

function reportWindowState() {
  reportThemeSource();
  reportAppearance();
}

function watchAppearance() {
  const root = document.documentElement;
  if (root === null) return;
  new MutationObserver(reportWindowState).observe(root, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', reportWindowState);
  reportWindowState();
}

function installDocumentState() {
  markDocument();
  watchAppearance();
}

if (document.documentElement === null) {
  window.addEventListener('DOMContentLoaded', installDocumentState, { once: true });
} else {
  installDocumentState();
}

ipcRenderer.on('provon:window:fullscreen', (_event, fullscreen) => {
  syncFullscreen(fullscreen === true);
});

// The preload runs for every navigation in the main window. Keep the two
// bridges separated: hosted pages only get the narrow desktop actions, while
// bundled local pages get the waiting-screen and agent-manager controls.

if (window.location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('provonLocal', {
    authState: () => ipcRenderer.invoke('provon:auth:state'),
    signIn: () => ipcRenderer.invoke('provon:auth:retry'),
    authBack: () => ipcRenderer.invoke('provon:auth:back'),
    copyLink: () => ipcRenderer.invoke('provon:auth:copy-link'),
    quit: () => ipcRenderer.invoke('provon:app:quit'),
    agents: {
      getState: () => ipcRenderer.invoke('provon:agents:get'),
      connect: (agents, projectRef, profiles) =>
        ipcRenderer.invoke('provon:agents:connect', { agents, projectRef, profiles }),
      disconnect: (agents, projectRef, profiles) =>
        ipcRenderer.invoke('provon:agents:disconnect', { agents, projectRef, profiles }),
      onRefresh: (callback) => {
        const listener = () => callback();
        ipcRenderer.on('provon:agents:refresh', listener);
        return () => ipcRenderer.removeListener('provon:agents:refresh', listener);
      },
    },
    remote: {
      get: () => ipcRenderer.invoke('provon:remote:get'),
      save: (input) => ipcRenderer.invoke('provon:remote:save', input),
      reset: () => ipcRenderer.invoke('provon:remote:reset'),
      close: () => ipcRenderer.invoke('provon:remote:close'),
    },
    onAuthStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('provon:auth:status', listener);
      return () => ipcRenderer.removeListener('provon:auth:status', listener);
    },
  });
} else if (hostedWorkbench) {
  contextBridge.exposeInMainWorld('provonDesktop', {
    platform: process.platform,
    openAgentManager: () => ipcRenderer.invoke('provon:agents:open'),
    agentConnections: async () => {
      const result = await ipcRenderer.invoke('provon:agents:connections');
      if (!result || result.ok !== true) {
        throw new Error((result && result.error) || 'Unable to read local agent connections.');
      }
      return result.agents;
    },
    onAgentConnectionsChanged: (callback) => {
      const listener = (_event, agents) => callback(agents);
      ipcRenderer.on('provon:agents:connections-changed', listener);
      return () => ipcRenderer.removeListener('provon:agents:connections-changed', listener);
    },
    signInWithProvider: async (providerId, callbackUrl, options) => {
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
    connectProvider: async (providerId) => {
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
  });
}
