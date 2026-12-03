import { describe, expect, it, vi } from 'vitest';
import type { AuthRateLimiter } from './rate-limit.js';
import { createAuthHandle, requestForAuthAction } from './handle.js';

describe('requestForAuthAction', () => {
  it('preserves the callback target for an OAuth GET callback', () => {
    const request = new Request('https://api.example.test/auth/callback/github?code=code', {
      headers: {
        cookie: 'authjs.callback-url=https%3A%2F%2Fapp.example.test%2F; authjs.state=state',
      },
    });

    expect(requestForAuthAction(request, 'callback')).toBe(request);
    expect(requestForAuthAction(request, 'callback').headers.get('cookie')).toContain(
      'authjs.callback-url=',
    );
  });

  it('discards a stale callback target when a new sign-in starts', () => {
    const request = new Request('https://api.example.test/auth/signin/github', {
      method: 'POST',
      headers: {
        cookie: 'authjs.callback-url=https%3A%2F%2Fold.example.test%2F; authjs.csrf-token=csrf',
      },
    });

    expect(requestForAuthAction(request, 'signin').headers.get('cookie')).toBe(
      'authjs.csrf-token=csrf',
    );
  });
});

describe('createAuthHandle', () => {
  it('returns a valid Workbench error URL when AuthJS rejects a request', async () => {
    const request = new Request('https://api.example.test/auth/signin/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-auth-return-redirect': '1',
      },
      body: new URLSearchParams({
        callbackUrl: 'https://app.example.test/',
        json: 'true',
      }),
    });
    const handle = createAuthHandle({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      trustHost: true,
      env: {
        PROVON_AUTH_ORIGIN: 'https://api.example.test',
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
        AUTH_GITHUB_CLIENT_ID: 'github-client',
        AUTH_GITHUB_CLIENT_SECRET: 'github-secret',
      },
    }).handle;

    const response = await handle({
      event: {
        request,
        url: new URL(request.url),
        cookies: { set: vi.fn() },
        locals: {},
      },
      resolve: vi.fn(async () => new Response('not found', { status: 404 })),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      url: 'https://app.example.test/login?error=MissingCSRF',
    });
  });

  it('rate limits direct POSTs to the credentials callback before AuthJS runs', async () => {
    const request = new Request('https://api.example.test/auth/callback/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email: 'victim@example.com', password: 'guess' }),
    });
    const allow = vi.fn().mockResolvedValue(false);
    const resolve = vi.fn(async () => new Response('not found', { status: 404 }));
    const handle = createAuthHandle({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      trustHost: true,
      authRateLimiter: { allow } as unknown as AuthRateLimiter,
      env: {
        PROVON_AUTH_ORIGIN: 'https://api.example.test',
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
      },
    }).handle;

    const response = await handle({
      event: {
        request,
        url: new URL(request.url),
        cookies: { set: vi.fn() },
        locals: {},
      },
      resolve,
    });

    expect(response.status).toBe(429);
    expect(allow).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'credentials_sign_in',
        identifier: 'victim@example.com',
      }),
    );
    // The request must be rejected before either AuthJS or the app resolve runs.
    expect(resolve).not.toHaveBeenCalled();
  });

  it('passes the credentials callback through to AuthJS when the limiter allows', async () => {
    const request = new Request('https://api.example.test/auth/callback/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email: 'user@example.com', password: 'password' }),
    });
    const allow = vi.fn().mockResolvedValue(true);
    const handle = createAuthHandle({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      trustHost: true,
      authRateLimiter: { allow } as unknown as AuthRateLimiter,
      env: {
        PROVON_AUTH_ORIGIN: 'https://api.example.test',
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
      },
    }).handle;

    const response = await handle({
      event: {
        request,
        url: new URL(request.url),
        cookies: { set: vi.fn() },
        locals: {},
      },
      resolve: vi.fn(async () => new Response('not found', { status: 404 })),
    });

    expect(allow).toHaveBeenCalledTimes(1);
    // Without a CSRF cookie AuthJS rejects the sign-in; the point is that the
    // request reached AuthJS rather than the rate limiter.
    expect(response.status).not.toBe(429);
  });
});
