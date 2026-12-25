import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  hydrateSidebarWidth,
  parseSidebarWidth,
  resolveSidebarDrag,
  setSidebarWidth,
  sidebarWidth,
} from './sidebar-width';

describe('clampSidebarWidth', () => {
  it('keeps widths inside the resizable range', () => {
    expect(clampSidebarWidth(300)).toBe(300);
    expect(clampSidebarWidth(MIN_SIDEBAR_WIDTH - 40)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(MAX_SIDEBAR_WIDTH + 40)).toBe(MAX_SIDEBAR_WIDTH);
  });

  it('rounds fractional widths and rejects non-finite values', () => {
    expect(clampSidebarWidth(240.6)).toBe(241);
    expect(clampSidebarWidth(Number.NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});

describe('parseSidebarWidth', () => {
  it('accepts numeric strings inside the range', () => {
    expect(parseSidebarWidth('300')).toBe(300);
  });

  it('clamps stale values outside the range', () => {
    expect(parseSidebarWidth('40')).toBe(MIN_SIDEBAR_WIDTH);
    expect(parseSidebarWidth('4000')).toBe(MAX_SIDEBAR_WIDTH);
  });

  it('defaults missing or malformed values safely', () => {
    expect(parseSidebarWidth(null)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth(undefined)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth('  ')).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth('nonsense')).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});

describe('resolveSidebarDrag', () => {
  it('previews the rail following the pointer', () => {
    expect(resolveSidebarDrag(224, 224, 300)).toEqual({ previewWidth: 300, closing: false });
    expect(resolveSidebarDrag(224, 224, 180)).toEqual({ previewWidth: 180, closing: false });
  });

  it('caps the preview at the maximum width', () => {
    expect(resolveSidebarDrag(400, 400, 900).previewWidth).toBe(MAX_SIDEBAR_WIDTH);
  });

  it('shrinks the preview to zero at the leftmost edge and marks the collapse', () => {
    expect(resolveSidebarDrag(224, 224, 0)).toEqual({ previewWidth: 0, closing: true });
    expect(resolveSidebarDrag(224, 222, -20)).toEqual({ previewWidth: 0, closing: true });
  });

  it('does not collapse while the pointer stays away from the left edge', () => {
    expect(resolveSidebarDrag(224, 224, 40)).toEqual({ previewWidth: 40, closing: false });
  });
});

describe('sidebar width persistence', () => {
  const originalLocalStorage = globalThis.localStorage;
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
      configurable: true,
      writable: true,
    });
    sidebarWidth.set(DEFAULT_SIDEBAR_WIDTH);
  });

  afterEach(() => {
    sidebarWidth.set(DEFAULT_SIDEBAR_WIDTH);
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('applies and persists a clamped width on commit', () => {
    expect(setSidebarWidth(320)).toBe(320);
    expect(get(sidebarWidth)).toBe(320);
    expect([...store.values()]).toEqual(['320']);
  });

  it('restores the persisted width on hydration', () => {
    setSidebarWidth(288);
    sidebarWidth.set(DEFAULT_SIDEBAR_WIDTH);

    hydrateSidebarWidth();

    expect(get(sidebarWidth)).toBe(288);
  });

  it('falls back to the default when the stored width is garbage', () => {
    store.set('provon.workbench.sidebarWidth', 'garbage');

    hydrateSidebarWidth();

    expect(get(sidebarWidth)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('leaves memory state untouched when storage is denied', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('denied');
        },
      },
      configurable: true,
      writable: true,
    });

    expect(() => setSidebarWidth(260)).not.toThrow();
    expect(get(sidebarWidth)).toBe(260);
    expect(() => hydrateSidebarWidth()).not.toThrow();
    expect(get(sidebarWidth)).toBe(260);
  });

  it('is a no-op during SSR when storage is unavailable', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    setSidebarWidth(260);
    expect(get(sidebarWidth)).toBe(260);
    expect(() => hydrateSidebarWidth()).not.toThrow();
    expect(get(sidebarWidth)).toBe(260);
  });
});
