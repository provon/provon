import { ipcRenderer } from 'electron';

const WORKBENCH_ORIGIN_ARGUMENT = '--provon-workbench-origin=';
const FRAME_INSETS_ARGUMENT = '--provon-frame-insets=';
const THEME_SOURCE_KEY = 'mode-watcher-mode';
const THEME_SOURCES = new Set(['light', 'dark', 'system']);

export type PreloadSurface = 'main-window' | 'window' | 'overlay';

const NON_CONTENT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'TITLE',
  'TEMPLATE',
  'NOSCRIPT',
]);
// SvelteKit's 1x1 announcement node and display: contents wrappers are not
// rendered route content.
const MIN_CONTENT_EXTENT = 8;

function hasRenderedContent(): boolean {
  const body = document.body;
  if (body === null) return false;
  for (const element of body.querySelectorAll('*')) {
    if (NON_CONTENT_TAGS.has(element.tagName)) continue;
    const bounds = element.getBoundingClientRect();
    if (bounds.width > MIN_CONTENT_EXTENT && bounds.height > MIN_CONTENT_EXTENT) return true;
  }
  return false;
}

/**
 * Reports once when the hosted Workbench has laid out its first route content,
 * so the main process can replace the startup splash without showing the empty
 * client-rendered shell.
 */
function installWorkbenchReadyReport(): void {
  let sent = false;
  function check(): void {
    if (sent || !hasRenderedContent()) return;
    sent = true;
    observer.disconnect();
    ipcRenderer.send('provon:workbench:ready');
  }
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden'],
  });
  check();
}

export function isMainFrame(): boolean {
  return (process as NodeJS.Process & { isMainFrame?: boolean }).isMainFrame !== false;
}

export function isLocalShellPath(pathname: string): boolean {
  return (
    window.location.protocol === 'provon-shell:' &&
    window.location.hostname === 'app' &&
    window.location.pathname === pathname &&
    isMainFrame()
  );
}

function workbenchOrigin(): string | null {
  const argument = process.argv.find((entry) => entry.startsWith(WORKBENCH_ORIGIN_ARGUMENT));
  return argument ? argument.slice(WORKBENCH_ORIGIN_ARGUMENT.length) : null;
}

function frameInsets(): Record<string, number> | null {
  const argument = process.argv.find((entry) => entry.startsWith(FRAME_INSETS_ARGUMENT));
  if (!argument) return null;
  try {
    const parsed: unknown = JSON.parse(argument.slice(FRAME_INSETS_ARGUMENT.length));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as Record<string, number>;
  } catch {
    return null;
  }
}

function localThemeSource(): string {
  return window.location.pathname === '/startup' ? 'dark' : 'system';
}

export function installPreloadDocumentState(surface: PreloadSurface): void {
  const workbench = workbenchOrigin();
  const frame = frameInsets();
  const hosted =
    window.location.protocol !== 'provon-shell:' &&
    window.location.protocol !== 'file:' &&
    workbench !== null &&
    window.location.origin === workbench &&
    isMainFrame();
  const tracksThemeSource = surface === 'main-window';
  const tracksAppearance = surface !== 'overlay';

  function applyFrameInsets(fullscreen: boolean): void {
    const root = document.documentElement;
    if (root === null || frame === null) return;
    const px = (value: number | undefined): string => `${fullscreen ? 0 : Number(value) || 0}px`;
    root.style.setProperty('--provon-titlebar-height', px(frame.titlebar));
    root.style.setProperty('--provon-frame-inset-top', px(frame.top));
    root.style.setProperty('--provon-frame-inset-leading', px(frame.leading));
    root.style.setProperty('--provon-frame-chrome-bottom', px(frame.chromeBottom));
    // The chrome row survives fullscreen: the Workbench keeps its leading
    // rows centred on the same band after the traffic lights hide.
    const chromeRowHeight = Number(frame.chromeRowHeight);
    if (chromeRowHeight > 0) {
      root.style.setProperty('--provon-frame-chrome-row-height', `${chromeRowHeight}px`);
    }
  }

  function markDocument(): void {
    const root = document.documentElement;
    if (root === null) return;
    root.dataset.platform = process.platform;
    applyFrameInsets(false);
  }

  function syncFullscreen(fullscreen: boolean): void {
    const root = document.documentElement;
    if (root === null) return;
    if (fullscreen) root.dataset.fullscreen = 'true';
    else delete root.dataset.fullscreen;
    applyFrameInsets(fullscreen);
  }

  function resolvedDark(): boolean | null {
    const root = document.documentElement;
    if (root === null) return null;
    const scheme = root.style.colorScheme;
    if (scheme === 'dark') return true;
    if (scheme === 'light') return false;
    if (root.classList.contains('dark')) return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  let lastAppearance: string | null = null;
  let lastThemeSource: string | null = null;

  function reportAppearance(): void {
    if (!tracksAppearance) return;
    const dark = resolvedDark();
    if (dark === null) return;
    const appearance = dark ? 'dark' : 'light';
    if (appearance === lastAppearance) return;
    lastAppearance = appearance;
    ipcRenderer.send('provon:window:appearance', appearance);
  }

  function reportThemeSource(): void {
    if (!tracksThemeSource) return;
    let source: string;
    if (hosted) {
      try {
        source = window.localStorage.getItem(THEME_SOURCE_KEY) ?? 'system';
      } catch {
        source = 'system';
      }
      if (!THEME_SOURCES.has(source)) source = 'system';
    } else if (window.location.protocol === 'provon-shell:') {
      source = localThemeSource();
    } else {
      return;
    }
    if (source === lastThemeSource) return;
    lastThemeSource = source;
    ipcRenderer.send('provon:window:theme-source', source);
  }

  function reportWindowState(): void {
    reportThemeSource();
    reportAppearance();
  }

  function install(): void {
    markDocument();
    const root = document.documentElement;
    if (root !== null) {
      new MutationObserver(reportWindowState).observe(root, {
        attributes: true,
        attributeFilter: ['class', 'style'],
      });
      window
        .matchMedia('(prefers-color-scheme: dark)')
        .addEventListener('change', reportWindowState);
      reportWindowState();
      if (hosted) installWorkbenchReadyReport();
    }
  }

  ipcRenderer.on('provon:window:fullscreen', (_event, fullscreen) => {
    syncFullscreen(fullscreen === true);
  });

  if (document.documentElement === null) {
    window.addEventListener('DOMContentLoaded', install, { once: true });
  } else {
    install();
  }
}
