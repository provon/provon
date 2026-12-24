import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopShellBridge, normalizeShellAuthStatus } from './bridge';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeShellAuthStatus', () => {
  it('keeps known states and non-empty optional fields', () => {
    expect(
      normalizeShellAuthStatus({ state: 'error', provider: 'Google', message: 'Denied' }),
    ).toEqual({ state: 'error', provider: 'Google', message: 'Denied' });
  });

  it('falls back to waiting for malformed values and drops empty fields', () => {
    expect(normalizeShellAuthStatus(null)).toEqual({ state: 'waiting' });
    expect(normalizeShellAuthStatus({ state: 'weird', provider: '', message: '' })).toEqual({
      state: 'waiting',
    });
  });
});

describe('desktopShellBridge', () => {
  it('returns the named bridge exposed on window', () => {
    const bridge = { getState: vi.fn() };
    vi.stubGlobal('window', { provonShellAgents: bridge });
    expect(desktopShellBridge('provonShellAgents')).toBe(bridge);
  });

  it('throws a descriptive error when the bridge is absent', () => {
    vi.stubGlobal('window', {});
    expect(() => desktopShellBridge('provonShellRemote')).toThrow(
      'provonShellRemote is unavailable on this desktop page.',
    );
  });
});
