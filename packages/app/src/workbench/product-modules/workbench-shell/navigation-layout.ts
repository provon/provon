import { browser } from '$app/environment';
import { get, writable } from 'svelte/store';

/**
 * Workbench navigation layouts:
 * - `launcher`: navigation lives behind the top-bar app-launcher grid.
 * - `sidebar`: a persistent global sidebar (mobile: slide-in sheet).
 */
export type NavigationLayout = 'launcher' | 'sidebar';

export const DEFAULT_NAVIGATION_LAYOUT: NavigationLayout = 'sidebar';

const NAVIGATION_LAYOUT_STORAGE_KEY = 'provon.workbench.navigationLayout';

export const navigationLayout = writable<NavigationLayout>(DEFAULT_NAVIGATION_LAYOUT);

/** Coerce an arbitrary stored value into a valid layout, defaulting safely. */
export function parseNavigationLayout(value: string | null | undefined): NavigationLayout {
  return value === 'launcher' || value === 'sidebar' ? value : DEFAULT_NAVIGATION_LAYOUT;
}

/**
 * Load the persisted layout once the shell mounts. SSR and the first client
 * render always use the default, so switching layouts never causes a
 * hydration mismatch; call this from an `onMount` hook.
 */
export function hydrateNavigationLayout(): void {
  if (!browser) return;
  navigationLayout.set(
    parseNavigationLayout(window.localStorage.getItem(NAVIGATION_LAYOUT_STORAGE_KEY)),
  );
}

/** Update the active layout and persist the preference. */
export function setNavigationLayout(layout: NavigationLayout): void {
  navigationLayout.set(layout);
  if (!browser) return;
  window.localStorage.setItem(NAVIGATION_LAYOUT_STORAGE_KEY, layout);
}

export function toggleNavigationLayout(): void {
  setNavigationLayout(get(navigationLayout) === 'sidebar' ? 'launcher' : 'sidebar');
}
