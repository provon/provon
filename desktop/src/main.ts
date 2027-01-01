import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  Notification,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  type Session,
} from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDesktopMenu } from './app-menu.js';
import {
  clearDesktopCredentials,
  connectAgents,
  disconnectAgents,
  disconnectDesktopManagedAgents,
  listConnections,
  listDesktopManagedAgents,
  listLocalAgentConnections,
  localAgentConnections,
  syncDeviceAgentConnections,
  type AgentConnectionsView,
  type ConnectionDeps,
  type LocalAgentConnection,
} from './agent-connections.js';
import { createAgentConnectionsIpc, type AgentConnectionsRequester } from './agent-ipc.js';
import { createAgentWindowController } from './agent-window.js';
import {
  beginBrowserSignIn,
  describeSignInError,
  type BrowserSignInHandle,
} from './browser-auth.js';
import { cliRunner, ensureShellPath, installLauncher } from './cli-launcher.js';
import { ConnectionStateStore } from './connection-state.js';
import {
  createShellProtocolHandler,
  isExactMainFrameSender,
  isHostedMainFrameSender,
  isShellPageUrl,
  SHELL_PATHS,
  SHELL_SCHEME,
  shellPageUrl,
} from './desktop-shell.js';
import { frameInsetsArgument, mainWindowFrame } from './frame-geometry.js';
import { removeLegacyLocalServerData } from './legacy-data.js';
import {
  buildSavedRemote,
  production,
  RemoteConfigStore,
  resolveRemote,
  type RemoteInput,
  type RemoteOrigins,
  type RemoteResolution,
  type SavedRemote,
} from './remote-config.js';
import {
  createRemoteSettingsController,
  type RemoteSettingsController,
  type RemoteSettingsResult,
  type RemoteSettingsState,
} from './remote-settings-window.js';
import {
  buildDesktopOpenAppUrl,
  DESKTOP_PROTOCOL,
  findProvonProtocolUrl,
  isProvonProtocolUrl,
} from './protocol-links.js';
import { createDesktopTray } from './tray.js';
import { packagedUpdateSource, UpdateCoordinator } from './update-coordinator.js';
import { createUpdateDialog, type UpdateDialog } from './update-dialog.js';
import { presentUpdateState } from './update-presentation.js';
import { createUpdatePrompts, type UpdatePrompts } from './update-prompts.js';
import { resolveUpdateScheduleConfig, UpdateSchedule } from './update-schedule.js';
import type { UpdateState } from './update-state.js';
import { leaveFullscreenForUpdate } from './update-window.js';
import { internalWorkbenchPath, navigation } from './workbench.js';
import { relayFullscreen, windowBackgroundColor } from './window-chrome.js';

app.setName('Provon');
// Must run before the app ready event so Chromium treats the local shell origin
// as a standard, secure origin without relaxing CSP. Smoke harnesses that yield
// before importing main register the scheme themselves before ready.
if (!app.isReady()) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SHELL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: false,
      },
    },
  ]);
}
// Electron also reports `app.isPackaged` as true when the app is launched with
// a directory (`electron .`); `process.defaultApp` identifies that development
// launch, where repository assets and local environment overrides apply.
const dev = Boolean(process.defaultApp) || !app.isPackaged;
const env = process.env;
if (dev && env['PROVON_DESKTOP_USER_DATA'])
  app.setPath('userData', env['PROVON_DESKTOP_USER_DATA']);
const dir = app.getPath('userData');
let workbench: string = production.workbench;
let api: string = production.api;
const remoteStore = new RemoteConfigStore(join(dir, 'remote.json'));
const assets = dev
  ? fileURLToPath(new URL('../assets/', import.meta.url))
  : join(process.resourcesPath, 'desktop-assets');
const cliEntry = dev
  ? fileURLToPath(new URL('../.generated/cli/dist/bin.js', import.meta.url))
  : join(process.resourcesPath, 'cli/dist/bin.js');
const cliHome = join(dir, 'cloud-cli');
const cliLauncher = join(cliHome, 'bin', 'provon');
const cliConfigPath = join(cliHome, 'config.json');
const preloadDir = dev
  ? fileURLToPath(new URL('../build/preload/', import.meta.url))
  : join(process.resourcesPath, 'desktop-shell/preload');
const shellDir = dev
  ? fileURLToPath(new URL('../build/shell/', import.meta.url))
  : join(process.resourcesPath, 'desktop-shell/app');
const boundsPath = join(dir, 'window-bounds.json');
const mainWindowPreload = join(preloadDir, 'workbench-preload.cjs');
const stateStore = new ConnectionStateStore(join(dir, 'agent-connections.json'));
const PARTITION = 'persist:provon-cloud';
const shellProtocolSessions = new WeakSet<Session>();
/** Matches the startup route's dark backdrop (`#09090c`) before its document paints. */
const STARTUP_BACKGROUND = '#09090c';
/** Reveals the main window when the hosted page never reports rendered content. */
const SPLASH_FALLBACK_MS = 10_000;
/** Lets the hidden Workbench renderer present its painted frame before the swap. */
const READY_FRAME_DELAY_MS = 50;

type AuthStatus = { state: 'idle' | 'waiting' | 'error'; provider?: string; message?: string };

let win: BrowserWindow | undefined;
let splash: BrowserWindow | undefined;
let splashFallback: ReturnType<typeof setTimeout> | undefined;
let ses: Session | undefined;
let tray: ReturnType<typeof createDesktopTray> | undefined;
let agents: ReturnType<typeof createAgentWindowController> | undefined;
let remoteSettings: RemoteSettingsController | undefined;
let updates: UpdateCoordinator | undefined;
let updateSchedule: UpdateSchedule | undefined;
let updateDialog: UpdateDialog | undefined;
let updatePrompts: UpdatePrompts | undefined;
let automaticUpdateCheck: (() => void) | undefined;
let updateInstalling = false;
let quitting = false;
let launcherReady = false;
let authFlow: BrowserSignInHandle | undefined;
let authStatus: AuthStatus = { state: 'idle' };
let signingIn = false;
let pendingProviderId: string | undefined;
let pendingProviderName: string | undefined;
let pendingEmail: string | undefined;
let pendingCallbackUrl: string | null = null;
let agentsWindowOrganizationRef: string | null = null;
let agentConnectionUpdates = Promise.resolve();
let lastPageUrl: string | undefined;
let trayHintShown = false;
let readyForProtocolFocus = false;
let pendingProtocolUrl: string | undefined;

function windowBackground(): string {
  return windowBackgroundColor(nativeTheme.shouldUseDarkColors);
}

function show(): void {
  if (splash && !splash.isDestroyed()) {
    if (splash.isMinimized()) splash.restore();
    splash.show();
    splash.focus();
    return;
  }
  const window = ensureMainWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function focusMainWindow(): void {
  show();
  if (process.platform === 'darwin') app.focus({ steal: true });
}

function registerProtocolClient(): void {
  // A development launch on macOS shares the generic Electron.app bundle; letting
  // it own `provon://` would hijack the scheme for every Electron app. Packaged
  // builds declare the scheme in Info.plist through electron-builder `protocols`.
  if (process.defaultApp && process.platform === 'darwin') return;
  if (process.defaultApp) {
    app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL, process.execPath, [app.getAppPath()]);
  } else {
    app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL);
  }
}

function handleProtocolUrl(url: string | undefined): void {
  if (!url || !isProvonProtocolUrl(url)) return;
  if (!readyForProtocolFocus) {
    pendingProtocolUrl = url;
    return;
  }
  focusMainWindow();
}

function initialBounds(): Electron.Rectangle | { width: number; height: number } {
  try {
    const b = JSON.parse(readFileSync(boundsPath, 'utf8'));
    if (
      [b.x, b.y, b.width, b.height].every(Number.isInteger) &&
      b.width >= 960 &&
      b.height >= 640 &&
      screen
        .getAllDisplays()
        .some(
          ({ workArea: a }) =>
            Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) >= 200 &&
            Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) >= 200,
        )
    ) {
      return b;
    }
  } catch {
    /* First launch or unavailable saved bounds. */
  }
  return { width: 1280, height: 800 };
}

function isWaitingPageLoaded(): boolean {
  if (!win || win.isDestroyed()) return false;
  return isShellPageUrl(win.webContents.getURL(), SHELL_PATHS.browserSignIn);
}

function installShellProtocol(target: Session): void {
  if (shellProtocolSessions.has(target)) return;
  shellProtocolSessions.add(target);
  target.protocol.handle('provon-shell', createShellProtocolHandler(shellDir));
}

function showTrayHint(): void {
  if (trayHintShown) return;
  trayHintShown = true;
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: 'Provon is still running',
        body: 'Agent hooks stay active. Open Provon from the menu bar.',
      }).show();
    }
  } catch {
    /* The tray icon remains the source of truth if notifications are unavailable. */
  }
}

/**
 * Frameless chrome shared by the main and startup windows: the page extends
 * under the native traffic lights, and the preload injects the frame insets
 * those pages reserve for them.
 */
function nativeWindowChrome() {
  return process.platform === 'darwin'
    ? {
        titleBarStyle: 'hiddenInset' as const,
        trafficLightPosition: mainWindowFrame.trafficLights,
        acceptFirstMouse: true,
      }
    : {};
}

function mainWindowWebPreferences(): Electron.WebPreferences {
  return {
    partition: PARTITION,
    preload: mainWindowPreload,
    additionalArguments: [
      `--provon-workbench-origin=${workbench}`,
      ...(process.platform === 'darwin' ? [frameInsetsArgument(mainWindowFrame)] : []),
    ],
    nodeIntegration: false,
    sandbox: true,
    contextIsolation: true,
  };
}

/**
 * Returns the main window, recreating it when a renderer or user action
 * destroyed the previous one so menu, tray, dock and second-instance actions
 * can always restore the app.
 */
function ensureMainWindow(options: { show?: boolean } = {}): BrowserWindow {
  if (win && !win.isDestroyed()) return win;
  const window = new BrowserWindow({
    ...initialBounds(),
    show: options.show ?? true,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: windowBackground(),
    icon: join(assets, 'icon.png'),
    ...nativeWindowChrome(),
    webPreferences: mainWindowWebPreferences(),
  });
  win = window;
  ses = window.webContents.session;
  installShellProtocol(ses);
  const contents = window.webContents;
  relayFullscreen(window);

  const allowPermission = (permission: string, origin: string) =>
    URL.parse(origin)?.origin === workbench &&
    ['clipboard-sanitized-write', 'fullscreen'].includes(permission);
  ses.setPermissionRequestHandler((wc, permission, done) =>
    done(allowPermission(permission, wc.getURL())),
  );
  ses.setPermissionCheckHandler((_wc, permission, origin) => allowPermission(permission, origin));

  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${SHELL_SCHEME}:`)) return { action: 'deny' };
    const action = navigation(url, workbench);
    if (action === 'inside') void window.loadURL(url).catch(() => {});
    else if (action === 'outside') void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Programmatic loadURL calls from the main process do not emit will-navigate;
  // any renderer-initiated attempt to reach the local shell scheme is blocked.
  const handleNavigation = (event: Electron.Event, target: string) => {
    if (target.startsWith(`${SHELL_SCHEME}:`)) {
      event.preventDefault();
      return;
    }
    const action = navigation(target, workbench);
    if (action === 'inside') return;
    event.preventDefault();
    if (action === 'outside') void shell.openExternal(target);
  };
  contents.on('will-navigate', handleNavigation);
  contents.on('will-redirect', (event, target, _inPlace, mainFrame) => {
    if (mainFrame) handleNavigation(event, target);
  });
  contents.on('did-navigate', (_event, url) => {
    if (url.startsWith(workbench)) lastPageUrl = url;
  });
  window.on('close', (event) => {
    try {
      writeFileSync(boundsPath, JSON.stringify(window.getNormalBounds()), { mode: 0o600 });
    } catch {
      /* Saving bounds must not prevent quitting. */
    }
    if (!quitting && !updateInstalling) {
      event.preventDefault();
      if (updateDialog?.isOpen) {
        updateDialog.focus();
        return;
      }
      window.hide();
      showTrayHint();
    }
  });
  window.on('closed', () => {
    if (win === window) win = undefined;
  });
  if (lastPageUrl) void window.loadURL(lastPageUrl).catch(() => {});
  return window;
}

/**
 * Startup splash shown while the bundled CLI is prepared and the hosted
 * Workbench loads in the hidden main window. The main window replaces it as
 * soon as the Workbench renders its first route content, so the empty
 * client-rendered shell never flashes between the splash and the next page.
 */
function createSplashWindow(): BrowserWindow {
  const window = new BrowserWindow({
    ...initialBounds(),
    minWidth: 960,
    minHeight: 640,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: STARTUP_BACKGROUND,
    icon: join(assets, 'icon.png'),
    ...nativeWindowChrome(),
    webPreferences: mainWindowWebPreferences(),
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => {
    if (target !== shellPageUrl(SHELL_PATHS.startup)) event.preventDefault();
  });
  // Closing the startup window aborts launch; it has no tray state to return to.
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    app.quit();
  });
  window.on('closed', () => {
    if (splash !== window) return;
    splash = undefined;
    clearSplashFallback();
  });
  return window;
}

function clearSplashFallback(): void {
  if (splashFallback === undefined) return;
  clearTimeout(splashFallback);
  splashFallback = undefined;
}

/** Swaps the startup splash for the main window once Workbench content exists. */
function revealMainWindow(): void {
  const splashWindow = splash;
  if (!splashWindow || quitting || !win || win.isDestroyed()) return;
  splash = undefined;
  clearSplashFallback();
  win.show();
  win.focus();
  if (!splashWindow.isDestroyed()) splashWindow.destroy();
}

function setAuthStatus(status: AuthStatus): void {
  authStatus = status;
  if (win && !win.isDestroyed()) {
    win.webContents.send('provon:auth:status', status);
  }
}

async function loadWorkbench(url = workbench): Promise<void> {
  const window = win;
  if (!window) return;
  while (!quitting && win === window && !window.isDestroyed()) {
    try {
      await window.loadURL(url);
      return;
    } catch (error) {
      if (quitting || win !== window || window.isDestroyed()) return;
      if ((error as { code?: string }).code === 'ERR_ABORTED') return;
      revealMainWindow();
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        message: 'Could not reach the Provon Workbench.',
        detail: `Check that ${workbench} is reachable, or change the server URL.`,
        buttons: ['Retry', 'Change Server…', 'Quit'],
        defaultId: 0,
        cancelId: 2,
      });
      if (response === 1) {
        const before = `${workbench}|${api}`;
        await openRemoteSettings();
        if (`${workbench}|${api}` === before) continue;
        return;
      }
      if (response !== 0) {
        app.quit();
        return;
      }
    }
  }
}

function loadWorkbenchLogin(
  input: { callbackUrl?: string | null; email?: string | null } = {},
): Promise<void> {
  const url = new URL('/login', workbench);
  if (input.callbackUrl) url.searchParams.set('callbackUrl', input.callbackUrl);
  if (input.email) url.searchParams.set('email', input.email);
  return loadWorkbench(url.toString());
}

function providerLabel(providerId: string, explicit?: string): string {
  const name = explicit?.trim();
  if (name) return name;
  const names: Record<string, string> = { apple: 'Apple', github: 'GitHub', google: 'Google' };
  return names[providerId] ?? providerId;
}

async function startProviderBrowserSignIn(providerId: string): Promise<void> {
  if (!ses || signingIn) {
    if (authFlow) await reopenBrowser();
    return;
  }
  signingIn = true;
  pendingProviderId = providerId;
  const name = providerLabel(providerId, pendingProviderName);
  setAuthStatus({ state: 'waiting', provider: name });
  try {
    if (win && !win.isDestroyed() && !isWaitingPageLoaded()) {
      await win.loadURL(shellPageUrl(SHELL_PATHS.browserSignIn));
    }
    const handle = await beginBrowserSignIn({
      apiOrigin: api,
      providerId,
      successUrl: buildDesktopOpenAppUrl(workbench),
      openExternal: (url) => shell.openExternal(url),
      fetchWithSession: (url, init) => ses!.fetch(url, init),
    });
    authFlow = handle;
    void handle.completion
      .then(async () => {
        if (authFlow === handle) authFlow = undefined;
        signingIn = false;
        pendingProviderId = undefined;
        pendingProviderName = undefined;
        pendingEmail = undefined;
        const target = pendingCallbackUrl
          ? new URL(pendingCallbackUrl, workbench).toString()
          : workbench;
        pendingCallbackUrl = null;
        setAuthStatus({ state: 'idle' });
        show();
        if (process.platform === 'darwin') app.focus({ steal: true });
        await loadWorkbench(target);
      })
      .catch((error: Error) => {
        if (authFlow === handle) authFlow = undefined;
        signingIn = false;
        if (quitting || error.message === 'Sign-in cancelled.') return;
        if (error.message === 'access_denied' || error.message === 'AccessDenied') {
          backToSignIn();
          return;
        }
        console.warn('[desktop] sign-in failed:', error.message);
        setAuthStatus({ state: 'error', message: describeSignInError(error.message) });
      });
  } catch (error) {
    signingIn = false;
    console.warn('[desktop] sign-in failed:', errorMessage(error));
    setAuthStatus({ state: 'error', message: describeSignInError(errorMessage(error)) });
  }
}

async function reopenBrowser(): Promise<void> {
  if (authFlow) {
    try {
      await authFlow.reopen();
      return;
    } catch (error) {
      setAuthStatus({
        state: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
  }
  if (signingIn) return;
  if (pendingProviderId) await startProviderBrowserSignIn(pendingProviderId);
}

function backToSignIn(): void {
  const callbackUrl = pendingCallbackUrl;
  const email = pendingEmail;
  if (authFlow) {
    const flow = authFlow;
    authFlow = undefined;
    signingIn = false;
    pendingProviderId = undefined;
    pendingProviderName = undefined;
    pendingCallbackUrl = null;
    pendingEmail = undefined;
    flow.cancel();
  } else {
    signingIn = false;
    pendingProviderId = undefined;
    pendingProviderName = undefined;
    pendingCallbackUrl = null;
    pendingEmail = undefined;
  }
  setAuthStatus({ state: 'idle' });
  void loadWorkbenchLogin({ callbackUrl, email });
}

function sendAgentConnections(agents: readonly LocalAgentConnection[]): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('provon:agents:connections-changed', agents);
}

/** Pushes the locally installed agents to the hosted Workbench after a view loads or changes. */
function publishAgentConnections(view: AgentConnectionsView): AgentConnectionsView {
  if (!view.scanError) sendAgentConnections(localAgentConnections(view.agents));
  return view;
}

function queueAgentConnectionUpdate<T>(update: () => Promise<T>): Promise<T> {
  const next = agentConnectionUpdates.then(update);
  agentConnectionUpdates = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** Re-reads the other agent manager window after a completed action. */
function refreshOtherAgentManager(requester: AgentConnectionsRequester): void {
  if (requester === 'workbench') {
    agents?.refresh();
    return;
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send('provon:agents:refresh');
  }
}

function connectionDeps(): ConnectionDeps {
  if (!ses || !launcherReady) {
    throw new Error('The bundled CLI is unavailable. Reinstall Provon and try again.');
  }
  const activeSession = ses;
  return {
    api: (path, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', workbench);
      return activeSession.fetch(`${api}${path}`, {
        ...init,
        headers,
        credentials: init?.credentials ?? 'include',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    },
    cli: cliRunner(cliLauncher),
    stateStore,
    cliConfigPath,
    apiOrigin: api,
  };
}

async function prepareDesktopSignOut(): Promise<boolean> {
  let deps: ConnectionDeps;
  try {
    deps = connectionDeps();
  } catch (error) {
    console.warn('[desktop] sign-out cleanup unavailable:', (error as Error).message);
    return true;
  }
  let managed: string[];
  try {
    managed = await listDesktopManagedAgents(deps);
  } catch (error) {
    throw new Error(
      `Could not inspect local agents before signing out: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (managed.length > 0) {
    const parent = BrowserWindow.getFocusedWindow() ?? (win && !win.isDestroyed() ? win : null);
    const options = {
      type: 'warning' as const,
      message: 'Sign out and disconnect agents?',
      detail:
        'Agents connected by Provon on this computer will be disconnected and their organization keys revoked. You can reconnect them after signing in.',
      buttons: ['Sign Out and Disconnect', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    if (response !== 0) return false;
  }
  await queueAgentConnectionUpdate(async () => {
    if (managed.length > 0) publishAgentConnections(await disconnectDesktopManagedAgents(deps));
    await clearDesktopCredentials(deps);
  });
  return true;
}

function launcherOptions() {
  return {
    executable: process.execPath,
    entry: cliEntry,
    config: cliConfigPath,
    apiOrigin: api,
  };
}

/** Parse an optional `{ organizationRef }` payload; undefined means keep the current window context. */
function parseOrganizationRefPayload(payload: unknown): string | null | undefined {
  if (payload === undefined || payload === null) return undefined;
  if (typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const raw = (payload as { organizationRef?: unknown }).organizationRef;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed && trimmed.length <= 200 ? trimmed : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateParentWindow(): BrowserWindow | undefined {
  if (splash && !splash.isDestroyed()) return splash;
  if (win && !win.isDestroyed()) return win;
  return BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
}

function publishUpdateState(state: UpdateState): UpdateState {
  updateInstalling = state.phase === 'installing';
  const progress =
    state.phase === 'downloading' && state.percent !== undefined
      ? Math.max(0, Math.min(1, state.percent / 100))
      : -1;
  if (win && !win.isDestroyed()) {
    try {
      win.setProgressBar(progress);
    } catch {
      /* Dock progress is best effort and must never interrupt the update. */
    }
  }
  tray?.setUpdateState(state);
  if (win && !win.isDestroyed()) {
    win.webContents.send('provon:updates:presentation', presentUpdateState(state));
  }
  if (state.phase === 'error' && state.failedOperation === 'install' && !quitting) {
    void updatePrompts?.reportFailure(state).catch((error: unknown) => {
      console.warn('[desktop] update failure dialog:', errorMessage(error));
    });
  }
  return state;
}

async function beforeUpdateRestart(): Promise<boolean> {
  authFlow?.cancel();
  authFlow = undefined;
  return true;
}

function checkForUpdates(): void {
  void updatePrompts?.checkForUpdates();
}

function sanitizeText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

async function remoteSettingsState(): Promise<RemoteSettingsState> {
  const saved = await remoteStore.read();
  const resolution = resolveRemote({ argv: process.argv, env, saved });
  return {
    effective: resolution.origins,
    defaults: production,
    saved,
    overrides: {
      workbench: overrideSource(resolution.sources.workbench),
      api: overrideSource(resolution.sources.api),
    },
  };
}

function overrideSource(source: RemoteResolution['sources']['workbench']): 'cli' | 'env' | null {
  return source === 'cli' || source === 'env' ? source : null;
}

async function openRemoteSettings(): Promise<void> {
  if (!remoteSettings) return;
  await remoteSettings.open();
}

async function commitRemoteSettings(nextSaved: SavedRemote): Promise<RemoteSettingsResult> {
  let resolution: RemoteResolution;
  try {
    resolution = resolveRemote({ argv: process.argv, env, saved: nextSaved });
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  const changed = resolution.origins.workbench !== workbench || resolution.origins.api !== api;
  if (changed) {
    let proceed: boolean;
    try {
      proceed = await prepareDesktopSignOut();
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    if (!proceed) return { ok: false, cancelled: true, error: 'Cancelled.' };
  }
  try {
    await remoteStore.write(nextSaved);
  } catch (error) {
    return { ok: false, error: `Could not save server settings: ${errorMessage(error)}` };
  }
  if (changed) {
    await applyRemote(resolution.origins);
  }
  return { ok: true, applied: changed };
}

async function saveRemoteSettings(input: RemoteInput): Promise<RemoteSettingsResult> {
  let saved: SavedRemote;
  try {
    saved = buildSavedRemote(input).saved;
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  return commitRemoteSettings(saved);
}

function resetRemoteSettings(): Promise<RemoteSettingsResult> {
  return commitRemoteSettings({ workbenchUrl: null, apiUrl: null });
}

/**
 * Switches the app to another server: cancels pending sign-in, clears the
 * shared session partition, rewrites the bundled CLI launchers for the new API
 * origin, and reloads the Workbench in a fresh window.
 */
async function applyRemote(next: RemoteOrigins): Promise<void> {
  workbench = next.workbench;
  api = next.api;
  if (authFlow) {
    authFlow.cancel();
    authFlow = undefined;
  }
  signingIn = false;
  pendingProviderId = undefined;
  pendingProviderName = undefined;
  pendingEmail = undefined;
  pendingCallbackUrl = null;
  lastPageUrl = undefined;
  const previous = win;
  win = undefined;
  ses = undefined;
  if (previous && !previous.isDestroyed()) {
    try {
      await previous.webContents.session.clearStorageData();
    } catch (error) {
      console.warn('[desktop] session reset failed:', errorMessage(error));
    }
    previous.destroy();
  }
  setAuthStatus({ state: 'idle' });
  launcherReady = false;
  terminalLauncherReady = undefined;
  try {
    await prepareAppLauncher();
  } catch (error) {
    console.warn('[desktop] CLI setup:', errorMessage(error));
  }
  await ensureTerminalLauncher();
  void ensureBundledTaskRunner();
  void refreshDeviceAgentConnections();
  ensureMainWindow();
  await loadWorkbench();
  agents?.refresh();
}

/** App-owned CLI shim used by installed hooks; lives inside the app data directory. */
async function prepareAppLauncher(): Promise<void> {
  await installLauncher({ ...launcherOptions(), launcher: cliLauncher });
  launcherReady = true;
}

/**
 * Starts the bundled CLI's local task runner when this computer has connected
 * agents. Idempotent: `runner start` returns the running process, and restarts a
 * host left on an older bundled CLI after an app update.
 */
async function ensureBundledTaskRunner(): Promise<void> {
  if (!launcherReady) return;
  try {
    const state = await stateStore.read();
    if (state.agents.length === 0) return;
    await cliRunner(cliLauncher)(['runner', 'start']);
  } catch (error) {
    console.warn('[desktop] task runner start:', errorMessage(error));
  }
}

async function refreshDeviceAgentConnections(): Promise<void> {
  if (!launcherReady) return;
  try {
    await queueAgentConnectionUpdate(async () => {
      const connections = await syncDeviceAgentConnections(connectionDeps());
      if (connections) sendAgentConnections(connections);
    });
  } catch (error) {
    console.warn('[desktop] agent connections:', errorMessage(error));
  }
}

let terminalLauncherReady: Promise<void> | undefined;

/**
 * Puts the bundled `provon` command on the terminal PATH (and replaces a stale
 * shim left by an older install). The Workbench's terminal instructions assume
 * the command exists before an agent is connected, so this runs on launch
 * instead of waiting for the first connection.
 */
function ensureTerminalLauncher(): Promise<void> {
  terminalLauncherReady ??= (async () => {
    const prefix = (dev && env['PROVON_DESKTOP_CLI_PREFIX']) || join(homedir(), '.provon');
    const terminalLauncher = join(prefix, 'bin', 'provon');
    try {
      await installLauncher({ ...launcherOptions(), launcher: terminalLauncher });
      await ensureShellPath(join(prefix, 'bin'), env);
    } catch (error) {
      // Keep a user's independently installed CLI and its PATH untouched.
      console.warn('[desktop] terminal launcher setup:', (error as Error).message);
    }
  })();
  return terminalLauncherReady;
}

function registerIpc(): void {
  const mainWindowContents = () => (win && !win.isDestroyed() ? win.webContents : undefined);
  const fromSignInShell = (event: Electron.IpcMainInvokeEvent): boolean =>
    isExactMainFrameSender(event, mainWindowContents(), shellPageUrl(SHELL_PATHS.browserSignIn));
  const fromHostedWorkbench = (event: Electron.IpcMainInvokeEvent): boolean =>
    isHostedMainFrameSender(event, mainWindowContents(), workbench);

  ipcMain.handle('provon:auth:state', (event) => {
    if (!fromSignInShell(event)) return { state: 'idle' as const };
    return authStatus;
  });
  ipcMain.handle('provon:auth:provider', (event, payload: unknown) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'Unknown sign-in provider.' };
    }
    const input = payload as {
      providerId?: unknown;
      callbackUrl?: unknown;
      email?: unknown;
      providerName?: unknown;
    };
    if (typeof input.providerId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(input.providerId)) {
      return { ok: false, error: 'Unknown sign-in provider.' };
    }
    pendingCallbackUrl = internalWorkbenchPath(input.callbackUrl, workbench);
    pendingEmail = sanitizeText(input.email, 320);
    pendingProviderName = sanitizeText(input.providerName, 64);
    const providerId = input.providerId;
    setImmediate(() => {
      void startProviderBrowserSignIn(providerId);
    });
    return { ok: true };
  });
  ipcMain.handle('provon:auth:copy-link', (event) => {
    if (!fromSignInShell(event)) return { ok: false };
    const url = authFlow?.authorizeUrl;
    if (!url) return { ok: false };
    clipboard.writeText(url);
    return { ok: true };
  });
  ipcMain.handle('provon:auth:connect-provider', async (event, payload: unknown) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'Unknown sign-in provider.' };
    }
    const providerId = (payload as { providerId?: unknown }).providerId;
    if (typeof providerId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(providerId)) {
      return { ok: false, error: 'Unknown sign-in provider.' };
    }
    const url = new URL('/settings/account/security', workbench);
    url.searchParams.set('connectProvider', providerId);
    try {
      await shell.openExternal(url.toString());
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:auth:signout-prepare', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    try {
      const proceed = await prepareDesktopSignOut();
      return proceed ? { ok: true } : { ok: false, cancelled: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle('provon:auth:retry', async (event) => {
    if (!fromSignInShell(event)) return { ok: false, error: 'Unavailable.' };
    try {
      await reopenBrowser();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle('provon:auth:back', (event) => {
    if (!fromSignInShell(event)) return { ok: false, error: 'Unavailable.' };
    setImmediate(() => backToSignIn());
    return { ok: true };
  });
  ipcMain.handle('provon:agents:open', (event, payload: unknown) => {
    if (!fromHostedWorkbench(event)) return { ok: false };
    const organizationRef = parseOrganizationRefPayload(payload);
    if (organizationRef !== undefined && organizationRef !== agentsWindowOrganizationRef) {
      agentsWindowOrganizationRef = organizationRef;
      agents?.refresh();
    }
    agents?.open();
    return { ok: true };
  });
  ipcMain.handle('provon:runner:start', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    try {
      await cliRunner(cliLauncher)(['runner', 'start']);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:runner:stop', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    try {
      await cliRunner(cliLauncher)(['runner', 'stop']);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:runner:device', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    try {
      const status = await cliRunner(cliLauncher)<{
        deviceId: string | null;
        deviceName: string | null;
      }>(['runner', 'status']);
      return { ok: true, deviceId: status.deviceId, deviceName: status.deviceName };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:source-folders:pick', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    if (!win || win.isDestroyed()) return { ok: false, error: 'Unavailable.' };
    try {
      const result = await dialog.showOpenDialog(win, {
        title: 'Select workspace folder',
        buttonLabel: 'Select',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled) return { ok: true, paths: [] };
      return { ok: true, paths: result.filePaths };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  ipcMain.handle('provon:agents:connections', async (event) => {
    if (!fromHostedWorkbench(event)) return { ok: false, error: 'Unavailable.' };
    try {
      return { ok: true, agents: await listLocalAgentConnections(connectionDeps()) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  const agentConnectionsIpc = createAgentConnectionsIpc({
    view: async ({ requester, organizationRef }) =>
      publishAgentConnections(
        await listConnections(
          connectionDeps(),
          requester === 'workbench'
            ? organizationRef
            : (organizationRef ?? agentsWindowOrganizationRef),
        ),
      ),
    connect: (input) =>
      queueAgentConnectionUpdate(async () =>
        publishAgentConnections(await connectAgents(connectionDeps(), input)),
      ),
    disconnect: (input) =>
      queueAgentConnectionUpdate(async () =>
        publishAgentConnections(await disconnectAgents(connectionDeps(), input)),
      ),
  });
  const agentConnectionsRequester = (
    event: Electron.IpcMainInvokeEvent,
  ): AgentConnectionsRequester | null => {
    if (agents?.ownsSender(event)) return 'agents-window';
    if (fromHostedWorkbench(event)) return 'workbench';
    return null;
  };
  const handleAgentConnections = (
    action: 'get' | 'connect' | 'disconnect',
    event: Electron.IpcMainInvokeEvent,
    payload: unknown,
  ) => {
    const requester = agentConnectionsRequester(event);
    if (!requester) return Promise.resolve({ ok: false as const, error: 'Unavailable.' });
    return agentConnectionsIpc[action]({ requester, payload }).then((result) => {
      if (result.ok && action !== 'get') refreshOtherAgentManager(requester);
      return result;
    });
  };
  ipcMain.handle('provon:agents:get', (event, payload: unknown) =>
    handleAgentConnections('get', event, payload),
  );
  ipcMain.handle('provon:agents:connect', (event, payload: unknown) =>
    handleAgentConnections('connect', event, payload),
  );
  ipcMain.handle('provon:agents:disconnect', (event, payload: unknown) =>
    handleAgentConnections('disconnect', event, payload),
  );
  ipcMain.handle('provon:updates:status', (event) => {
    if (!fromHostedWorkbench(event)) return { phase: 'idle' as const };
    return presentUpdateState(updates?.state ?? { phase: 'idle' });
  });
  ipcMain.handle('provon:updates:open', async (event) => {
    if (!fromHostedWorkbench(event)) return;
    await updatePrompts?.checkForUpdates();
  });
  // The hosted page preload reports once its first route content has been laid
  // out; reveal the hidden main window over the startup splash after that frame
  // is painted so the empty client-rendered shell is never shown.
  ipcMain.on('provon:workbench:ready', (event) => {
    if (!splash) return;
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    if (event.senderFrame !== win.webContents.mainFrame) return;
    setTimeout(() => revealMainWindow(), READY_FRAME_DELAY_MS);
  });
  // The preload mirrors the page's resolved color scheme so native window
  // surfaces (resize fill, rounded corners) follow the in-page theme.
  ipcMain.on('provon:window:appearance', (event, appearance: unknown) => {
    if (appearance !== 'light' && appearance !== 'dark') return;
    if (event.senderFrame !== event.sender.mainFrame) return;
    const target = BrowserWindow.fromWebContents(event.sender);
    if (!target || target.isDestroyed()) return;
    target.setBackgroundColor(windowBackgroundColor(appearance === 'dark'));
  });
  // The Workbench's stored mode preference drives nativeTheme so native chrome
  // (traffic lights, menus) matches the in-page theme instead of the OS appearance.
  ipcMain.on('provon:window:theme-source', (event, source: unknown) => {
    if (source !== 'light' && source !== 'dark' && source !== 'system') return;
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    if (event.senderFrame !== win.webContents.mainFrame) return;
    nativeTheme.themeSource = source;
  });
}

async function start(): Promise<void> {
  app.setAboutPanelOptions({ applicationName: 'Provon', applicationVersion: app.getVersion() });
  registerProtocolClient();
  try {
    const saved = await remoteStore.read();
    const resolution = resolveRemote({ argv: process.argv, env, saved });
    workbench = resolution.origins.workbench;
    api = resolution.origins.api;
  } catch (error) {
    dialog.showErrorBox('Invalid server configuration', errorMessage(error));
    app.quit();
    return;
  }
  try {
    await removeLegacyLocalServerData(dir);
  } catch (error) {
    console.warn('[desktop] legacy data cleanup:', (error as Error).message);
  }
  installShellProtocol(session.defaultSession);
  installShellProtocol(session.fromPartition(PARTITION));
  const splashWindow = createSplashWindow();
  splash = splashWindow;
  await splashWindow.loadURL(shellPageUrl(SHELL_PATHS.startup));
  if (process.platform === 'darwin') app.dock?.setIcon(join(assets, 'icon.png'));
  // The main window loads the hosted Workbench hidden behind the splash until
  // the page reports rendered content (or the fallback deadline passes).
  ensureMainWindow({ show: false });
  splashFallback = setTimeout(() => revealMainWindow(), SPLASH_FALLBACK_MS);
  try {
    await prepareAppLauncher();
  } catch (error) {
    console.warn('[desktop] CLI setup:', (error as Error).message);
  }
  await ensureTerminalLauncher();
  void ensureBundledTaskRunner();
  void refreshDeviceAgentConnections();

  agents = createAgentWindowController({
    pageUrl: shellPageUrl(SHELL_PATHS.agents),
    preloadPath: join(preloadDir, 'agents-preload.cjs'),
  });
  registerIpc();
  remoteSettings = createRemoteSettingsController({
    pageUrl: shellPageUrl(SHELL_PATHS.server),
    preloadPath: join(preloadDir, 'remote-settings-preload.cjs'),
    getState: remoteSettingsState,
    save: saveRemoteSettings,
    reset: resetRemoteSettings,
  });

  const updateSourceAvailable = packagedUpdateSource();
  updates = new UpdateCoordinator({
    publish: publishUpdateState,
    beforeRestart: beforeUpdateRestart,
    enabled: () => updateSourceAvailable,
  });
  updateSchedule = new UpdateSchedule(updates, resolveUpdateScheduleConfig(env));
  updateDialog = createUpdateDialog({
    pageUrl: shellPageUrl(SHELL_PATHS.update),
    preloadPath: join(preloadDir, 'update-preload.cjs'),
  });
  updatePrompts = createUpdatePrompts({
    coordinator: updates,
    schedule: updateSchedule,
    currentVersion: () => app.getVersion(),
    parentWindow: updateParentWindow,
    prepareWindow: (window) => leaveFullscreenForUpdate(window),
    ensureVisible: show,
    dialog: updateDialog,
    isQuitting: () => quitting,
  });

  installDesktopMenu({
    openWorkbench: show,
    openAgents: () => agents?.open(),
    openServerSettings: () => void openRemoteSettings(),
    checkForUpdates,
    devTools: dev,
  });
  tray = createDesktopTray({
    assetsDir: assets,
    version: app.getVersion(),
    showWindow: show,
    openAgents: () => agents?.open(),
    checkForUpdates,
    quit: () => app.quit(),
  });

  if (updateSourceAvailable) {
    automaticUpdateCheck = () => {
      if (!quitting) {
        void updateSchedule?.check().catch((error: unknown) => {
          console.warn('[desktop] update check:', errorMessage(error));
        });
      }
    };
    powerMonitor.on('resume', automaticUpdateCheck);
    app.on('browser-window-focus', automaticUpdateCheck);
    automaticUpdateCheck();
  }

  await loadWorkbench();
  readyForProtocolFocus = true;
  if (pendingProtocolUrl) {
    pendingProtocolUrl = undefined;
    focusMainWindow();
  }
}

if (app.requestSingleInstanceLock()) {
  app.on('before-quit', () => {
    quitting = true;
    clearSplashFallback();
    authFlow?.cancel();
    if (automaticUpdateCheck) {
      powerMonitor.off('resume', automaticUpdateCheck);
      app.off('browser-window-focus', automaticUpdateCheck);
      automaticUpdateCheck = undefined;
    }
    updateSchedule?.dispose();
    updateSchedule = undefined;
    updates?.dispose();
    updates = undefined;
    updatePrompts = undefined;
    updateDialog?.dispose();
    updateDialog = undefined;
    tray?.destroy();
    tray = undefined;
    agents?.destroy();
    agents = undefined;
    remoteSettings?.destroy();
    remoteSettings = undefined;
  });
  app.on('window-all-closed', () => undefined);
  app.on('activate', show);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleProtocolUrl(url);
  });
  app.on('second-instance', (_event, argv) => {
    const link = findProvonProtocolUrl(argv);
    if (link) handleProtocolUrl(link);
    else show();
  });
  handleProtocolUrl(findProvonProtocolUrl(process.argv));
  process.on('SIGTERM', () => app.quit());
  process.on('SIGINT', () => app.quit());
  void app
    .whenReady()
    .then(start)
    .catch((error: Error) => {
      dialog.showErrorBox('Provon could not start', error.message);
      app.quit();
    });
} else {
  app.quit();
}
