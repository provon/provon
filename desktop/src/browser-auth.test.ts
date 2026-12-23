import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  beginBrowserSignIn,
  buildDesktopAuthorizeUrl,
  createPkcePair,
  describeSignInError,
  parseBrowserCallback,
} from './browser-auth.js';

describe('desktop browser authorization helpers', () => {
  it('creates a PKCE verifier and matching S256 challenge', () => {
    const pair = createPkcePair();
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pair.challenge).toBe(createHash('sha256').update(pair.verifier).digest('base64url'));
  });

  it('builds the native client authorize URL', () => {
    const url = new URL(
      buildDesktopAuthorizeUrl({
        apiOrigin: 'https://api.provon.test',
        redirectUri: 'http://127.0.0.1:4000/callback',
        state: 'state-123',
        codeChallenge: 'challenge',
      }),
    );
    expect(url.pathname).toBe('/v1/auth/user-access/authorize');
    expect(url.searchParams.get('client_id')).toBe('provon-desktop');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4000/callback');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('code_challenge')).toBe('challenge');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('provider')).toBeNull();

    const providerUrl = new URL(
      buildDesktopAuthorizeUrl({
        apiOrigin: 'https://api.provon.test',
        redirectUri: 'http://127.0.0.1:4000/callback',
        state: 'state-123',
        codeChallenge: 'challenge',
        providerId: 'google',
      }),
    );
    expect(providerUrl.searchParams.get('provider')).toBe('google');
  });

  it('validates callback state, errors, and codes', () => {
    expect(parseBrowserCallback('http://127.0.0.1/callback?state=s&code=udh_x', 's')).toEqual({
      ok: true,
      code: 'udh_x',
    });
    expect(parseBrowserCallback('http://127.0.0.1/callback?state=wrong&code=udh_x', 's')).toEqual({
      ok: false,
      error: 'The sign-in response did not match this request.',
      mismatch: true,
    });
    expect(
      parseBrowserCallback('http://127.0.0.1/callback?state=wrong&error=access_denied', 's'),
    ).toEqual({
      ok: false,
      error: 'The sign-in response did not match this request.',
      mismatch: true,
    });
    expect(
      parseBrowserCallback('http://127.0.0.1/callback?state=s&error=access_denied', 's'),
    ).toEqual({
      ok: false,
      error: 'access_denied',
    });
    expect(parseBrowserCallback('http://127.0.0.1/callback?state=s', 's')).toMatchObject({
      ok: false,
    });
  });

  it('maps provider error codes to actionable messages', () => {
    expect(describeSignInError('access_denied')).toMatch(/cancelled/i);
    expect(describeSignInError('OAuthAccountNotLinked')).toMatch(
      /already belongs to an existing account/,
    );
    expect(describeSignInError('OAuthCallbackError')).toMatch(/could not complete sign-in/);
    expect(describeSignInError('InvalidCheck')).toMatch(/expired/);
    expect(describeSignInError('Sign-in timed out. Try again.')).toBe(
      'Sign-in timed out. Try again.',
    );
    expect(describeSignInError('something-else')).toBe('Unable to sign in. Please try again.');
  });
});

const SUCCESS_URL = 'https://app.provon.test/open-app?source=login&app_brand=provon';

describe('beginBrowserSignIn', () => {
  it('opens the browser, receives the loopback callback, and exchanges the code', async () => {
    let exchanged: URLSearchParams | null = null;
    const api = createServer((request, response) => {
      if (request.url === '/v1/auth/user-access/session' && request.method === 'POST') {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          exchanged = new URLSearchParams(body);
          response.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': 'smoke=authenticated; Path=/; HttpOnly; SameSite=Lax',
          });
          response.end(
            '{"ok":true,"user":{"id":"user_1","email":"user@example.com","name":"User"}}',
          );
        });
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    const apiOrigin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

    let browserStatus = 0;
    let browserLocation: string | null = null;
    let browserHeaders = new Headers();
    const handle = await beginBrowserSignIn({
      apiOrigin,
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl);
        const redirectUri = url.searchParams.get('redirect_uri')!;
        const state = url.searchParams.get('state')!;
        const response = await fetch(`${redirectUri}?code=udh_provon_test&state=${state}`, {
          redirect: 'manual',
        });
        browserStatus = response.status;
        browserHeaders = response.headers;
        browserLocation = response.headers.get('location');
        await response.text();
      },
    });

    await handle.completion;
    expect(browserStatus).toBe(303);
    expect(browserLocation).toBe(SUCCESS_URL);
    expect(browserHeaders.get('cache-control')).toBe('no-store');
    expect(browserHeaders.get('referrer-policy')).toBe('no-referrer');
    expect(exchanged?.get('client_id')).toBe('provon-desktop');
    expect(exchanged?.get('code')).toBe('udh_provon_test');
    expect(exchanged?.get('grant_type')).toBe('authorization_code');
    const authorizeUrl = new URL(handle.authorizeUrl);
    const verifier = exchanged?.get('code_verifier') ?? '';
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      authorizeUrl.searchParams.get('code_challenge'),
    );
    expect(exchanged?.get('redirect_uri')).toBe(authorizeUrl.searchParams.get('redirect_uri'));
    api.close();
  });

  it('ignores callbacks whose state does not match and keeps waiting', async () => {
    let wrongStatus = 0;
    const handle = await beginBrowserSignIn({
      apiOrigin: 'http://127.0.0.1:1',
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async (authorizeUrl) => {
        const redirectUri = new URL(authorizeUrl).searchParams.get('redirect_uri')!;
        const response = await fetch(
          `${redirectUri}?error=access_denied&code=udh_provon_test&state=wrong`,
        );
        wrongStatus = response.status;
      },
    });
    expect(wrongStatus).toBe(400);
    let settled = false;
    void handle.completion.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    handle.cancel();
    await expect(handle.completion).rejects.toThrow(/cancelled/);
  });

  it('rejects an error callback that carries the matching state', async () => {
    const handle = await beginBrowserSignIn({
      apiOrigin: 'http://127.0.0.1:1',
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl);
        const redirectUri = url.searchParams.get('redirect_uri')!;
        const state = url.searchParams.get('state')!;
        await fetch(`${redirectUri}?error=access_denied&state=${state}`);
      },
    });
    await expect(handle.completion).rejects.toThrow(/access_denied/);
  });

  it('can be cancelled from the waiting screen', async () => {
    const handle = await beginBrowserSignIn({
      apiOrigin: 'http://127.0.0.1:1',
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async () => undefined,
    });
    handle.cancel();
    await expect(handle.completion).rejects.toThrow(/cancelled/);
  });

  it('serves a readable page to a browser that returns after cancellation', async () => {
    const handle = await beginBrowserSignIn({
      apiOrigin: 'http://127.0.0.1:1',
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async () => undefined,
    });
    const authorizeUrl = new URL(handle.authorizeUrl);
    const redirectUri = authorizeUrl.searchParams.get('redirect_uri')!;
    const state = authorizeUrl.searchParams.get('state')!;
    handle.cancel();
    await expect(handle.completion).rejects.toThrow(/cancelled/);

    const response = await fetch(`${redirectUri}?code=late&state=${state}`);
    expect(response.status).toBe(410);
    expect(await response.text()).toContain('cancelled or has expired');
  });

  it('shows a readable cancellation page when the browser reports access_denied', async () => {
    let browserBody = '';
    const handle = await beginBrowserSignIn({
      apiOrigin: 'http://127.0.0.1:1',
      successUrl: SUCCESS_URL,
      timeoutMs: 5000,
      fetchWithSession: fetch,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl);
        const redirectUri = url.searchParams.get('redirect_uri')!;
        const state = url.searchParams.get('state')!;
        const response = await fetch(`${redirectUri}?error=access_denied&state=${state}`);
        browserBody = await response.text();
      },
    });
    await expect(handle.completion).rejects.toThrow(/access_denied/);
    expect(browserBody).toContain('Sign-in cancelled');
    expect(browserBody).toContain('cancelled in your browser');
    expect(browserBody).not.toContain('window.close()');
  });
});
