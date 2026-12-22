import { describe, expect, it, vi } from 'vitest';
import { getSetCookieHeaders } from '../http/cookies.js';
import type { AuthHandle, Session } from './types.js';
import { createIdentityHttpRoutes } from './routes.js';

describe('createIdentityHttpRoutes', () => {
  it('returns the request session and applies cookies written by the auth handle', async () => {
    const session = testSession();
    const authHandle: AuthHandle = async ({ event, resolve }) => {
      event.locals.auth = async () => session;
      event.locals.getSession = event.locals.auth;
      event.cookies.set('provon.session', 'refreshed', {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
      });
      return resolve(event);
    };
    const app = createIdentityHttpRoutes({
      authHandle,
    });

    const response = await app.request('/_workspace/session');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(session);
    expect(response.headers.get('set-cookie')).toContain(
      'provon.session=refreshed; Path=/; HttpOnly; SameSite=Lax; Secure',
    );
  });

  it('returns null when no workspace session exists', async () => {
    const app = createIdentityHttpRoutes({
      authHandle: async ({ event, resolve }) => {
        event.locals.auth = async () => null;
        return resolve(event);
      },
    });

    const response = await app.request('/_workspace/session');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toBeNull();
  });

  it('does not append a session-cookie cleanup header when no session exists', async () => {
    const app = createIdentityHttpRoutes({
      env: { PROVON_AUTH_COOKIE_DOMAIN: '.example.test' },
      authHandle: async ({ event, resolve }) => {
        event.locals.auth = async () => null;
        return resolve(event);
      },
    });

    const response = await app.request('/_workspace/session');

    expect(response.status).toBe(200);
    expect(getSetCookieHeaders(response.headers)).toEqual([]);
  });

  it('lets the auth handle own AuthJS responses and preserves its Set-Cookie headers', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      expect(event.request.method).toBe('POST');
      expect(event.url.pathname).toBe('/auth/callback/credentials');
      return new Response(JSON.stringify({ url: '/' }), {
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'authjs.session-token=token; Path=/; HttpOnly',
        },
      });
    });
    const app = createIdentityHttpRoutes({
      authHandle,
    });

    const response = await app.request('/auth/callback/credentials', {
      method: 'POST',
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ url: '/' });
    expect(response.headers.get('set-cookie')).toContain('authjs.session-token=token');
    expect(authHandle).toHaveBeenCalledOnce();
  });

  it('uses a 404 fallback when the auth handle does not recognize an auth path', async () => {
    const app = createIdentityHttpRoutes({
      authHandle: ({ event, resolve }) => resolve(event),
    });

    const response = await app.request('/auth/not-an-action');

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not found');
  });

  it('encapsulates AuthJS CSRF and credentials form submission behind JSON', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      if (event.url.pathname === '/auth/csrf') {
        return Response.json(
          { csrfToken: 'csrf-token' },
          {
            headers: {
              'set-cookie': 'authjs.csrf-token=csrf-cookie; Path=/; HttpOnly',
            },
          },
        );
      }
      expect(event.url.pathname).toBe('/auth/callback/credentials');
      expect(event.request.headers.get('cookie')).toContain('authjs.csrf-token=csrf-cookie');
      const body = new URLSearchParams(await event.request.text());
      expect(body.get('email')).toBe('user@example.com');
      expect(body.get('password')).toBe('password123');
      expect(body.get('csrfToken')).toBe('csrf-token');
      expect(body.get('callbackUrl')).toBe('https://app.example.test/projects/local');
      return Response.json(
        { url: 'https://app.example.test/projects/local' },
        {
          headers: {
            'set-cookie':
              '__Secure-authjs.session-token=session; Domain=.example.test; Path=/; HttpOnly; Secure; SameSite=Lax',
          },
        },
      );
    });
    const app = createIdentityHttpRoutes({ authHandle });

    const response = await app.request(
      new Request('https://api.example.test/v1/auth/sessions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.test',
        },
        body: JSON.stringify({
          email: 'USER@example.com',
          password: 'password123',
          callbackUrl: '/projects/local',
        }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectTo: 'https://app.example.test/projects/local',
    });
    const cookies = getSetCookieHeaders(response.headers);
    expect(cookies.some((cookie) => cookie.startsWith('authjs.csrf-token=csrf-cookie'))).toBe(true);
    expect(cookies).toContain(
      '__Secure-authjs.session-token=session; Domain=.example.test; Path=/; HttpOnly; Secure; SameSite=Lax',
    );
    expect(
      cookies.filter(
        (cookie) =>
          cookie.startsWith('__Secure-authjs.session-token=;') || cookie.includes('Max-Age=0'),
      ),
    ).toEqual([]);
  });

  it('preserves the verified-password email verification state', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      if (event.url.pathname === '/auth/csrf') {
        return Response.json(
          { csrfToken: 'csrf-token' },
          { headers: { 'set-cookie': 'authjs.csrf-token=csrf-cookie; Path=/' } },
        );
      }
      return Response.json({
        url: 'https://app.example.test/login?error=CredentialsSignin&code=email_not_verified',
      });
    });
    const app = createIdentityHttpRoutes({ authHandle });

    const response = await app.request(
      new Request('https://api.example.test/v1/auth/sessions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.test',
        },
        body: JSON.stringify({
          email: 'unverified@example.com',
          password: 'correct-password',
        }),
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'EMAIL_NOT_VERIFIED' },
    });
    expect(
      getSetCookieHeaders(response.headers).filter((cookie) =>
        cookie.startsWith('__Secure-authjs.session-token='),
      ),
    ).toEqual([]);
  });

  it('rejects rate-limited credential attempts before starting AuthJS', async () => {
    const authHandle = vi.fn<AuthHandle>();
    const allow = vi.fn(async () => false);
    const app = createIdentityHttpRoutes({
      authHandle,
      authRateLimiter: { allow },
    });

    const response = await app.request('/v1/auth/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'USER@example.com',
        password: 'password123',
      }),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(allow).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'credentials_sign_in',
        identifier: 'user@example.com',
      }),
    );
    expect(authHandle).not.toHaveBeenCalled();
  });

  it('starts only configured providers without exposing AuthJS paths', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      if (event.url.pathname === '/auth/csrf') {
        return Response.json(
          { csrfToken: 'csrf-token' },
          { headers: { 'set-cookie': 'authjs.csrf-token=csrf-cookie; Path=/' } },
        );
      }
      expect(event.url.pathname).toBe('/auth/signin/github');
      return Response.json({ url: 'https://github.com/login/oauth/authorize' });
    });
    const app = createIdentityHttpRoutes({
      authHandle,
      env: {
        AUTH_GITHUB_CLIENT_ID: 'client-id',
        AUTH_GITHUB_CLIENT_SECRET: 'client-secret',
      },
    });

    const providers = await app.request('/v1/auth/providers');
    await expect(providers.json()).resolves.toEqual({
      providers: [{ id: 'github', name: 'GitHub', canLinkAccount: true }],
      ssoProviders: [],
    });

    const response = await app.request('/v1/auth/providers/github/authorizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callbackUrl: '/' }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectTo: 'https://github.com/login/oauth/authorize',
    });

    const unknown = await app.request('/v1/auth/providers/google/authorizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callbackUrl: '/' }),
    });
    expect(unknown.status).toBe(404);
    expect(authHandle).toHaveBeenCalledTimes(2);
  });

  it('validates signout callback paths before invoking AuthJS', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      if (event.url.pathname === '/auth/csrf') {
        return Response.json(
          { csrfToken: 'csrf-token' },
          { headers: { 'set-cookie': 'authjs.csrf-token=csrf-cookie; Path=/' } },
        );
      }
      const body = new URLSearchParams(await event.request.text());
      expect(body.get('callbackUrl')).toBe('https://app.example.test/login');
      return Response.json({ url: 'https://app.example.test/login' });
    });
    const app = createIdentityHttpRoutes({ authHandle });

    const response = await app.request(
      new Request('https://api.example.test/v1/auth/session', {
        method: 'DELETE',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.test',
        },
        body: JSON.stringify({ callbackUrl: '//attacker.example/sign-out' }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      redirectTo: 'https://app.example.test/login',
    });
  });

  it('signs the browser session out and resumes a native authorization', async () => {
    const authHandle = vi.fn<AuthHandle>(async ({ event }) => {
      if (event.url.pathname === '/auth/csrf') {
        return Response.json(
          { csrfToken: 'csrf-token' },
          { headers: { 'set-cookie': 'authjs.csrf-token=csrf-cookie; Path=/' } },
        );
      }
      expect(event.url.pathname).toBe('/auth/signout');
      return Response.json(
        { url: 'https://app.example.test/login' },
        { headers: { 'set-cookie': 'authjs.session-token=; Path=/; Max-Age=0' } },
      );
    });
    const app = createIdentityHttpRoutes({ authHandle });

    const response = await app.request(
      new Request('https://api.example.test/v1/auth/user-access/switch-account', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          return_to: '/v1/auth/user-access/authorize?client_id=provon-cli&state=abcdefghijklmnop',
        }),
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      '/v1/auth/user-access/authorize?client_id=provon-cli&state=abcdefghijklmnop',
    );
    expect(getSetCookieHeaders(response.headers)).toContain(
      'authjs.session-token=; Path=/; Max-Age=0',
    );
  });

  it('rejects a switch-account return target outside the native authorization route', async () => {
    const authHandle = vi.fn<AuthHandle>();
    const app = createIdentityHttpRoutes({ authHandle });

    const response = await app.request(
      new Request('https://api.example.test/v1/auth/user-access/switch-account', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ return_to: 'https://attacker.example/steal' }),
      }),
    );

    expect(response.status).toBe(400);
    expect(authHandle).not.toHaveBeenCalled();
  });
});

function testSession(): Session {
  return {
    user: {
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    },
    expires: '2099-01-01T00:00:00.000Z',
  };
}
