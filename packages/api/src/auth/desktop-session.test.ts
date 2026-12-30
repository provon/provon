import { decode } from '@auth/core/jwt';
import { describe, expect, it } from 'vitest';
import { createDesktopSessionIssuer } from './desktop-session.js';
import { AUTH_SESSION_ISSUED_AT_CLAIM } from './session-claims.js';
import { DEFAULT_SECURE_SESSION_COOKIE_NAME } from './session-cookies.js';

const NOW = 1_700_000_000_000;

function sessionRequest(url = 'https://api.provon.dev/v1/auth/user-access/session'): Request {
  return new Request(url, { method: 'POST' });
}

describe('desktop session issuer', () => {
  it('mints an AuthJS-readable session cookie scoped to the shared domain', async () => {
    const secret = 'desktop-session-secret';
    const issuer = createDesktopSessionIssuer({
      secret,
      env: { PROVON_AUTH_COOKIE_DOMAIN: '.provon.dev' },
      now: () => NOW,
    });

    const { setCookie } = await issuer.issue(
      {
        id: 'user_1',
        email: 'user@example.com',
        name: 'User',
        emailVerified: NOW,
        image: null,
      },
      sessionRequest(),
    );

    expect(setCookie).toContain(`${DEFAULT_SECURE_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('Domain=.provon.dev');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const value = setCookie
      .split(';', 1)[0]!
      .slice(`${DEFAULT_SECURE_SESSION_COOKIE_NAME}=`.length);
    const token = await decode({ token: value, secret, salt: DEFAULT_SECURE_SESSION_COOKIE_NAME });
    expect(token).toMatchObject({
      sub: 'user_1',
      email: 'user@example.com',
      name: 'User',
      [AUTH_SESSION_ISSUED_AT_CLAIM]: NOW,
    });
  });

  it('uses the non-secure AuthJS default for a plain HTTP request without overrides', async () => {
    const issuer = createDesktopSessionIssuer({ secret: 'secret', env: {}, now: () => NOW });
    const { setCookie } = await issuer.issue(
      {
        id: 'user_1',
        email: 'user@example.com',
        name: null,
        emailVerified: null,
        image: null,
      },
      sessionRequest('http://127.0.0.1:8787/v1/auth/user-access/session'),
    );
    expect(setCookie.startsWith('authjs.session-token=')).toBe(true);
    expect(setCookie).not.toContain('Secure');
  });

  it('follows the trusted public request origin like AuthJS for multi-origin lists', async () => {
    const issuer = createDesktopSessionIssuer({
      secret: 'secret',
      env: { PROVON_WORKBENCH_ORIGINS: 'http://localhost:5173,https://app.example.test' },
      trustHost: true,
      now: () => NOW,
    });
    const { setCookie } = await issuer.issue(
      {
        id: 'user_1',
        email: 'user@example.com',
        name: null,
        emailVerified: null,
        image: null,
      },
      new Request('http://internal:8787/v1/auth/user-access/session', {
        method: 'POST',
        headers: {
          'x-forwarded-host': 'app.example.test',
          'x-forwarded-proto': 'https',
        },
      }),
    );
    expect(setCookie.startsWith(`${DEFAULT_SECURE_SESSION_COOKIE_NAME}=`)).toBe(true);
    expect(setCookie).toContain('Secure');
  });

  it('issues a cookie after the exchange request form body was consumed', async () => {
    const secret = 'desktop-session-secret';
    const issuer = createDesktopSessionIssuer({
      secret,
      env: {
        PROVON_AUTH_COOKIE_DOMAIN: '.provon.dev',
        PROVON_AUTH_TRUST_HOST: 'true',
        PROVON_AUTH_ORIGIN: 'https://api.provon.dev',
      },
      now: () => NOW,
    });
    const request = new Request('https://api.provon.dev/v1/auth/user-access/session', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-host': 'api.provon.dev',
        'x-forwarded-proto': 'https',
      },
      body: 'grant_type=authorization_code&client_id=provon-desktop',
    });
    await request.formData();

    const { setCookie } = await issuer.issue(
      {
        id: 'user_1',
        email: 'user@example.com',
        name: 'User',
        emailVerified: NOW,
        image: null,
      },
      request,
    );

    expect(setCookie).toContain(`${DEFAULT_SECURE_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('Domain=.provon.dev');
    expect(setCookie).toContain('Secure');
  });

  it('prefers an explicitly configured session cookie name', async () => {
    const issuer = createDesktopSessionIssuer({
      secret: 'secret',
      env: { PROVON_AUTH_SESSION_COOKIE_NAME: '__Secure-provon.session' },
      now: () => NOW,
    });
    const { setCookie } = await issuer.issue(
      {
        id: 'user_1',
        email: 'user@example.com',
        name: null,
        emailVerified: null,
        image: null,
      },
      sessionRequest('http://127.0.0.1:8787/v1/auth/user-access/session'),
    );
    expect(setCookie.startsWith('__Secure-provon.session=')).toBe(true);
    expect(setCookie).toContain('Secure');
  });
});
