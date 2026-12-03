import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, apiUrl, configuredBrowserApiOrigin } from './origin';

describe('browser API origin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('routes browser requests directly to the configured API origin with credentials', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://app.example.test' } });
    vi.stubGlobal('__PROVON_API_ORIGIN__', 'https://api.example.test');
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ ok: true }));

    await apiFetch(fetchImpl, '/v1/account');

    expect(configuredBrowserApiOrigin()).toBe('https://api.example.test');
    expect(apiUrl('/v1/account')).toBe('https://api.example.test/v1/account');
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.test/v1/account', {
      credentials: 'include',
    });
  });

  it('keeps server-side requests relative', () => {
    vi.stubGlobal('__PROVON_API_ORIGIN__', 'https://api.example.test');

    expect(configuredBrowserApiOrigin()).toBe('https://api.example.test');
    expect(apiUrl('/v1/account')).toBe('/v1/account');
  });
});
