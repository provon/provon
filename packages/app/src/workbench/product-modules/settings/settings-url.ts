import { browser } from '$app/environment';
import { goto, pushState, replaceState } from '$app/navigation';
import { page } from '$app/state';

type SettingsHistoryState = {
  settingsOverlay?: boolean;
  settingsHref?: string;
};

/**
 * Open the unified settings overlay above the current page.
 *
 * SvelteKit shallow routing updates `page.state` without changing the active
 * route, so the canonical settings URL lives in state while the underlying
 * page stays mounted. Direct links fall back to the real `/settings` route.
 */
export function openSettings(href: string): void {
  if (!browser) return;
  if (settingsOverlayIsOpen()) {
    replaceState(href, overlayState(href));
    return;
  }
  pushState(href, { ...pageState(), settingsOverlay: true, settingsHref: href });
}

/** Switch scope or section inside an already-open settings overlay. */
export function navigateSettings(href: string): void {
  openSettings(href);
}

/**
 * Close the overlay. In-app opens return to the previous history entry; direct
 * links fall back to the owning resource so closing never lands on a blank
 * settings route.
 */
export function closeSettings(fallbackHref: string): void {
  if (!browser) return;
  if (settingsOpenedFromHistory()) {
    history.back();
    return;
  }
  void goto(fallbackHref);
}

export function settingsOpenedFromHistory(): boolean {
  if (!browser) return false;
  return Boolean(settingsHistoryState()?.settingsOverlay);
}

/** Reactive trigger for shallow-routed overlay URL changes. */
export function settingsHistoryHref(): string | null {
  if (!browser) return null;
  return settingsHistoryState()?.settingsHref ?? null;
}

/** Canonical settings URL for the overlay, whether it is shallow-routed or loaded directly. */
export function currentSettingsHref(): string | null {
  if (!browser) return null;
  const pathname = window.location.pathname;
  if (isSettingsPathname(pathname)) return `${pathname}${window.location.search}`;
  return null;
}

export function currentSettingsPathname(): string | null {
  if (!browser) return null;
  const pathname = window.location.pathname;
  return isSettingsPathname(pathname) ? pathname : null;
}

export function currentSettingsSearchParams(): URLSearchParams {
  if (!browser) return new URLSearchParams();
  return new URL(window.location.href).searchParams;
}

function settingsOverlayIsOpen(): boolean {
  return settingsOpenedFromHistory() || isSettingsPath();
}

function isSettingsPath(): boolean {
  return isSettingsPathname(window.location.pathname);
}

export function isSettingsPathname(pathname: string): boolean {
  return pathname === '/settings' || pathname.startsWith('/settings/');
}

function overlayState(href: string): App.PageState {
  return {
    ...pageState(),
    settingsOverlay: settingsOpenedFromHistory(),
    settingsHref: href,
  };
}

function pageState(): Record<string, unknown> {
  return { ...(page.state as Record<string, unknown> | null) };
}

function settingsHistoryState(): SettingsHistoryState | null {
  return page.state as SettingsHistoryState | null;
}
