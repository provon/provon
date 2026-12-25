import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  TRACE_DETAIL_VIEW_STORAGE_KEY,
  isTraceDetailViewMode,
  readStoredTraceDetailViewMode,
  resolveTraceDetailViewMode,
  storeTraceDetailViewMode,
} from './trace-detail-view';

/**
 * The trace detail page (?view=) and the trace drawer (requestedView) must
 * resolve Tree vs Trajectory the same way, so the rule lives here and both
 * views call it.
 */

describe('resolveTraceDetailViewMode', () => {
  it('honours an explicit request over the stored preference', () => {
    expect(resolveTraceDetailViewMode({ requested: 'trajectory', stored: 'tree' })).toBe(
      'trajectory',
    );
  });

  it('falls back to the stored preference when nothing is requested', () => {
    expect(resolveTraceDetailViewMode({ requested: null, stored: 'trajectory' })).toBe(
      'trajectory',
    );
  });

  it('defaults to trajectory with neither a request nor a preference', () => {
    expect(resolveTraceDetailViewMode({})).toBe('trajectory');
  });

  it('keeps trajectory for a lone trace: a single trace still carries turns', () => {
    expect(resolveTraceDetailViewMode({ requested: 'trajectory', stored: 'trajectory' })).toBe(
      'trajectory',
    );
  });

  it('a requested tree view overrides a stored trajectory preference', () => {
    expect(resolveTraceDetailViewMode({ requested: 'tree', stored: 'trajectory' })).toBe('tree');
  });
});

describe('isTraceDetailViewMode', () => {
  it('accepts only the two known views', () => {
    expect(isTraceDetailViewMode('tree')).toBe(true);
    expect(isTraceDetailViewMode('trajectory')).toBe(true);
    for (const value of ['Trajectory', '', 'spans', null, undefined, 1]) {
      expect(isTraceDetailViewMode(value)).toBe(false);
    }
  });
});

describe('trace detail view preference storage', () => {
  const originalLocalStorage = globalThis.localStorage;

  function installStorage(impl: Partial<Storage>): void {
    Object.defineProperty(globalThis, 'localStorage', {
      value: impl,
      configurable: true,
      writable: true,
    });
  }

  beforeEach(() => {
    const store = new Map<string, string>();
    installStorage({
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('round-trips a stored preference', () => {
    storeTraceDetailViewMode('trajectory');
    expect(readStoredTraceDetailViewMode()).toBe('trajectory');
    storeTraceDetailViewMode('tree');
    expect(readStoredTraceDetailViewMode()).toBe('tree');
  });

  it('reads trajectory for an absent or unrecognized stored value', () => {
    expect(readStoredTraceDetailViewMode()).toBe('trajectory');
    globalThis.localStorage.setItem(TRACE_DETAIL_VIEW_STORAGE_KEY, 'nonsense');
    expect(readStoredTraceDetailViewMode()).toBe('trajectory');
  });

  it('does not throw when storage access is denied', () => {
    installStorage({
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    expect(readStoredTraceDetailViewMode()).toBe('trajectory');
    expect(() => storeTraceDetailViewMode('trajectory')).not.toThrow();
  });
});
