import { writable } from 'svelte/store';

/**
 * Workbench sidebar rail geometry: the shell's sidebar is pointer-resizable,
 * remembers its width across visits, and collapses when dragged all the way
 * to the viewport's left edge.
 */

/** Matches the sidebar primitive's default 14rem rail. */
export const DEFAULT_SIDEBAR_WIDTH = 224;
export const MIN_SIDEBAR_WIDTH = 168;
export const MAX_SIDEBAR_WIDTH = 420;

/** Pointer travel within this many pixels of the viewport's left edge closes the rail. */
const SIDEBAR_CLOSE_EDGE_PX = 8;

const SIDEBAR_WIDTH_STORAGE_KEY = 'provon.workbench.sidebarWidth';

export const sidebarWidth = writable(DEFAULT_SIDEBAR_WIDTH);

/** True while the rail follows the pointer; width transitions yield to the drag. */
export const sidebarResizing = writable(false);

/** Clamp a pixel width into the resizable rail range. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(Math.max(Math.round(width), MIN_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH);
}

/** Coerce a persisted value into a valid rail width, defaulting safely. */
export function parseSidebarWidth(value: string | null | undefined): number {
  if (value == null || value.trim() === '') return DEFAULT_SIDEBAR_WIDTH;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : DEFAULT_SIDEBAR_WIDTH;
}

/** Restore the persisted width once the shell mounts; SSR renders the default. */
export function hydrateSidebarWidth(): void {
  if (typeof localStorage === 'undefined') return;
  let stored: string | null;
  try {
    stored = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
  } catch {
    return;
  }
  sidebarWidth.set(parseSidebarWidth(stored));
}

/** Commit a rail width in range and persist it for the next visit. */
export function setSidebarWidth(width: number): number {
  const next = clampSidebarWidth(width);
  sidebarWidth.set(next);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // Storage can be denied (private mode); the width still applies in memory.
    }
  }
  return next;
}

export interface SidebarDragOutcome {
  /** Width the rail previews at the pointer's current position. */
  previewWidth: number;
  /** Whether releasing here collapses the sidebar instead of committing a width. */
  closing: boolean;
}

/** Resolve a pointer position during a rail drag against its start position. */
export function resolveSidebarDrag(
  startWidth: number,
  startX: number,
  clientX: number,
): SidebarDragOutcome {
  const rawWidth = startWidth + (clientX - startX);
  return {
    previewWidth: Math.min(Math.max(rawWidth, 0), MAX_SIDEBAR_WIDTH),
    closing: clientX <= SIDEBAR_CLOSE_EDGE_PX,
  };
}
