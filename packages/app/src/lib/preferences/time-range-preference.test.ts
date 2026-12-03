import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { parseRelativeTimeRange } from '@provon/observability/time-range';
import {
  hasExplicitTimeRange,
  persistTimeRangePreference,
  readTimeRangePreference,
} from './time-range-preference';

const analysis = (projectId: string) => ({ projectId, view: 'analysis' as const });
const guardrail = (projectId: string) => ({ projectId, view: 'guardrail' as const });

describe('hasExplicitTimeRange', () => {
  it('detects the standard range parameters', () => {
    expect(hasExplicitTimeRange(new URLSearchParams('range=7d'))).toBe(true);
    expect(hasExplicitTimeRange(new URLSearchParams('from=1&to=2'))).toBe(true);
    expect(hasExplicitTimeRange(new URLSearchParams('start=1&end=2'))).toBe(true);
  });

  it('treats empty values as absent', () => {
    expect(hasExplicitTimeRange(new URLSearchParams('range='))).toBe(false);
    expect(hasExplicitTimeRange(new URLSearchParams())).toBe(false);
  });

  it('honours a custom parameter list', () => {
    expect(hasExplicitTimeRange(new URLSearchParams('range=7d'), ['window'])).toBe(false);
    expect(hasExplicitTimeRange(new URLSearchParams('window=7d'), ['window'])).toBe(true);
  });
});

describe('time-range preference storage', () => {
  const originalLocalStorage = globalThis.localStorage;
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('round-trips a relative window', () => {
    persistTimeRangePreference(analysis('p1'), '7d');
    expect(readTimeRangePreference(analysis('p1'))).toBe('7d');
  });

  it('keeps windows isolated per project and view', () => {
    persistTimeRangePreference(analysis('p1'), '7d');
    persistTimeRangePreference(analysis('p2'), '30d');
    persistTimeRangePreference(guardrail('p1'), '6h');
    expect(readTimeRangePreference(analysis('p1'))).toBe('7d');
    expect(readTimeRangePreference(analysis('p2'))).toBe('30d');
    expect(readTimeRangePreference(guardrail('p1'))).toBe('6h');
    expect(readTimeRangePreference(guardrail('p2'))).toBeNull();
  });

  it('returns null when nothing is stored', () => {
    expect(readTimeRangePreference(analysis('p1'))).toBeNull();
  });

  it('rejects garbage and absolute custom intervals when reading', () => {
    persistTimeRangePreference(analysis('p1'), '7d');
    const key = [...store.keys()][0]!;
    for (const value of ['nonsense', '7', 'd', '7x', '1700000000000-1700086400000']) {
      store.set(key, value);
      expect(readTimeRangePreference(analysis('p1'))).toBeNull();
    }
  });

  it('does not persist an absolute custom interval', () => {
    persistTimeRangePreference(analysis('p1'), '1700000000000-1700086400000');
    expect(store.size).toBe(0);
    expect(readTimeRangePreference(analysis('p1'))).toBeNull();
  });

  it('clamps the window to the retention ceiling when reading', () => {
    persistTimeRangePreference(analysis('p1'), '90d');
    const sevenDays = parseRelativeTimeRange('7d')?.durationMs ?? 0;
    expect(readTimeRangePreference(analysis('p1'), sevenDays)).toBe('7d');
  });

  it('does not clamp when the retention ceiling is unrestricted', () => {
    persistTimeRangePreference(analysis('p1'), '90d');
    expect(readTimeRangePreference(analysis('p1'), null)).toBe('90d');
  });

  it('overwrites the previous window on a later commit', () => {
    persistTimeRangePreference(analysis('p1'), '7d');
    persistTimeRangePreference(analysis('p1'), '30d');
    expect(readTimeRangePreference(analysis('p1'))).toBe('30d');
  });

  it('does not throw when storage access is denied', () => {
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
    expect(readTimeRangePreference(analysis('p1'))).toBeNull();
    expect(() => persistTimeRangePreference(analysis('p1'), '7d')).not.toThrow();
  });

  it('returns null when localStorage is unavailable', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(readTimeRangePreference(analysis('p1'))).toBeNull();
    expect(() => persistTimeRangePreference(analysis('p1'), '7d')).not.toThrow();
  });
});
