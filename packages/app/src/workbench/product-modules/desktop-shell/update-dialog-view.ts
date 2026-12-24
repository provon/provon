import type { UpdateDialogViewData } from '$lib/desktop-shell/bridge';

export interface UpdateDialogModelState {
  readonly view: UpdateDialogViewData | null;
  readonly visible: boolean;
}

export function initialUpdateDialogState(): UpdateDialogModelState {
  return { view: null, visible: false };
}

/**
 * Main-process updates replace the card in place; stale revisions are ignored and
 * `null` only starts the 150ms fade while the main process tears down the surface.
 */
export function reduceUpdateDialogState(
  current: UpdateDialogModelState,
  incoming: UpdateDialogViewData | null,
): UpdateDialogModelState {
  if (incoming === null) {
    return { view: current.view, visible: false };
  }
  if (current.view !== null && incoming.revision <= current.view.revision) {
    return current;
  }
  return { view: incoming, visible: true };
}

/** Returns the next Tab focus index (wrapping at both ends), or null when empty. */
export function nextDialogFocusIndex(
  currentIndex: number,
  length: number,
  backwards: boolean,
): number | null {
  if (length <= 0) return null;
  if (currentIndex < 0) return backwards ? length - 1 : 0;
  return (currentIndex + (backwards ? -1 : 1) + length) % length;
}
