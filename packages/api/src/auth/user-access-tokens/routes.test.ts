import { describe, expect, it, vi } from 'vitest';
import { createUserAccessTokenRoutes } from './routes.js';

describe('user access token routes', () => {
  it('redirects unauthenticated browser requests through the Workbench sign-in page', async () => {
    const app = createUserAccessTokenRoutes({
      service: service(),
      getUser: vi.fn(async () => undefined),
      env: {},
    });

    const response = await app.request(
      'https://provon.test/v1/auth/user-access/authorize?state=abcdefghijklmnop',
    );
    const location = new URL(response.headers.get('location')!);

    expect(response.status).toBe(303);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('callbackUrl')).toBe('/authorize?state=abcdefghijklmnop');
  });

  it('passes a requested third-party provider through to the sign-in page', async () => {
    const app = createUserAccessTokenRoutes({
      service: service(),
      getUser: vi.fn(async () => undefined),
      env: {},
    });

    const response = await app.request(
      'https://provon.test/v1/auth/user-access/authorize?state=abcdefghijklmnop&provider=google',
    );
    const location = new URL(response.headers.get('location')!);

    expect(response.status).toBe(303);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('provider')).toBe('google');
    expect(location.searchParams.get('callbackUrl')).toBe(
      '/authorize?state=abcdefghijklmnop&provider=google',
    );
  });

  it('keeps token exchange independent from browser sessions', async () => {
    const exchangeToken = vi.fn(async () => Response.json({ access_token: 'uat_provon_test' }));
    const getUser = vi.fn(async () => undefined);
    const app = createUserAccessTokenRoutes({
      service: service({ exchangeToken }),
      getUser,
      env: {},
    });

    const response = await app.request('/v1/auth/user-access/token', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(exchangeToken).toHaveBeenCalledOnce();
    expect(getUser).not.toHaveBeenCalled();
  });

  it('exchanges a desktop handoff code for a Workbench session', async () => {
    const exchangeSession = vi.fn(async () =>
      Response.json({ ok: true }, { headers: { 'set-cookie': 'authjs.session-token=sealed' } }),
    );
    const getUser = vi.fn(async () => undefined);
    const app = createUserAccessTokenRoutes({
      service: service({ exchangeSession }),
      getUser,
      env: {},
    });

    const response = await app.request('/v1/auth/user-access/session', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('authjs.session-token=sealed');
    expect(exchangeSession).toHaveBeenCalledOnce();
    expect(getUser).not.toHaveBeenCalled();
  });
});

function service(overrides: Record<string, unknown> = {}) {
  return {
    authorizeForSessionUser: vi.fn(async () => new Response('authorized')),
    exchangeToken: vi.fn(async () => new Response(null, { status: 400 })),
    exchangeSession: vi.fn(async () => new Response(null, { status: 400 })),
    revokeToken: vi.fn(async () => new Response(null)),
    ...overrides,
  } as never;
}
