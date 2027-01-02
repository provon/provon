import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncDashboardUrl } from './dashboard-url-state';

const navigation = vi.hoisted(() => ({ ready: false, replaceState: vi.fn() }));
vi.mock('$app/navigation', () => ({
  replaceState: (url: string, state: unknown) => {
    // Mirrors the actual router's failure before its mounted root exists.
    if (!navigation.ready)
      throw new TypeError('Cannot read properties of undefined (reading $set)');
    navigation.replaceState(url, state);
  },
}));

beforeEach(() => {
  navigation.ready = false;
  navigation.replaceState.mockReset();
  vi.stubGlobal('window', {
    location: new URL('https://app.example.test/projects/project-one/dashboard?keep=1#chart'),
    history: { state: { 'sveltekit:states': {} } },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('dashboard URL synchronization after initial navigation', () => {
  it('does not invoke shallow routing during initial CSR component effects', () => {
    expect(() => syncDashboardUrl(false, 'all', [])).not.toThrow();
    expect(navigation.replaceState).not.toHaveBeenCalled();
  });

  it('applies the configured range after navigation is ready without losing other URL fields', () => {
    syncDashboardUrl(false, 'all', []);
    navigation.ready = true;
    syncDashboardUrl(true, 'all', []);
    expect(navigation.replaceState).toHaveBeenCalledExactlyOnceWith(
      '/projects/project-one/dashboard?keep=1&range=all#chart',
      {},
    );
  });

  it('preserves filters in the first post-navigation synchronization', () => {
    navigation.ready = true;
    const filters = [{ column: 'environment', operator: 'eq' as const, value: 'production' }];
    syncDashboardUrl(true, '7d', filters);
    const url = new URL(navigation.replaceState.mock.calls[0][0], 'https://app.example.test');
    expect(url.searchParams.get('range')).toBe('7d');
    expect(JSON.parse(url.searchParams.get('df')!)).toEqual(filters);
    expect(url.searchParams.get('keep')).toBe('1');
  });

  it('does not replace an already normalized explicit range', () => {
    vi.stubGlobal('window', {
      location: new URL('https://app.example.test/projects/project-one/dashboard?range=all'),
      history: { state: { 'sveltekit:states': {} } },
    });
    navigation.ready = true;
    syncDashboardUrl(true, 'all', []);
    expect(navigation.replaceState).not.toHaveBeenCalled();
  });

  it('leaves the URL alone while the settings overlay owns the history entry', () => {
    vi.stubGlobal('window', {
      location: new URL('https://app.example.test/settings/organizations/demo/general'),
      history: { state: { 'sveltekit:states': { settingsOverlay: true } } },
    });
    navigation.ready = true;
    syncDashboardUrl(true, '30d', []);
    expect(navigation.replaceState).not.toHaveBeenCalled();
  });
});
