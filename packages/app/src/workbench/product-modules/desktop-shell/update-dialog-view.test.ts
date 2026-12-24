import { describe, expect, it } from 'vitest';
import type { UpdateDialogViewData } from '$lib/desktop-shell/bridge';
import {
  initialUpdateDialogState,
  nextDialogFocusIndex,
  reduceUpdateDialogState,
} from './update-dialog-view';

function view(revision: number): UpdateDialogViewData {
  return {
    revision,
    title: 'Provon Update',
    message: 'Update available',
    detail: 'Details',
    buttons: ['Download', 'Later'],
    cancelId: 1,
    closeLabel: 'Close',
    technicalDetails: '',
    technicalDetailsLabel: 'View technical details',
  };
}

describe('reduceUpdateDialogState', () => {
  it('ignores stale or duplicate revisions and replaces in place on newer revisions', () => {
    const first = reduceUpdateDialogState(initialUpdateDialogState(), view(3));
    expect(first.visible).toBe(true);
    expect(reduceUpdateDialogState(first, view(3))).toBe(first);
    expect(reduceUpdateDialogState(first, view(2))).toBe(first);
    expect(reduceUpdateDialogState(first, view(4)).view?.revision).toBe(4);
  });

  it('keeps the last view during the fade-out and restores visibility on a retained surface', () => {
    const first = reduceUpdateDialogState(initialUpdateDialogState(), view(1));
    const closing = reduceUpdateDialogState(first, null);
    expect(closing).toEqual({ view: first.view, visible: false });
    expect(reduceUpdateDialogState(closing, view(2)).visible).toBe(true);
  });
});

describe('nextDialogFocusIndex', () => {
  it('wraps forward and backward and handles empty or unfocused containers', () => {
    expect(nextDialogFocusIndex(-1, 3, false)).toBe(0);
    expect(nextDialogFocusIndex(-1, 3, true)).toBe(2);
    expect(nextDialogFocusIndex(2, 3, false)).toBe(0);
    expect(nextDialogFocusIndex(0, 3, true)).toBe(2);
    expect(nextDialogFocusIndex(0, 0, false)).toBeNull();
  });
});
