import { createPkceChallenge } from '@provon/auth/oauth/grant-store';
import { describe, expect, it } from 'vitest';
import { redirectDesktopAuthorizationError } from './desktop-return.js';

const VERIFIER = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';

describe('redirectDesktopAuthorizationError', () => {
  it('returns a browser OAuth failure to the desktop loopback listener', async () => {
    const callbackUrl = await desktopCallbackUrl();
    const response = Response.redirect(
      'https://app.example.test/login?error=OAuthAccountNotLinked',
      302,
    );
    const request = new Request(
      'https://api.example.test/auth/callback/google?error=access_denied&state=oauth-state',
      {
        headers: {
          cookie: `__Secure-authjs.callback-url=${encodeURIComponent(callbackUrl)}`,
        },
      },
    );

    const redirected = redirectDesktopAuthorizationError(response, request);

    expect(redirected?.status).toBe(303);
    const location = new URL(redirected!.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('http://127.0.0.1:4123/callback');
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('abcdefghijklmnop');
  });

  it('falls back to the normalized AuthJS error when the provider returned none', async () => {
    const callbackUrl = await desktopCallbackUrl();
    const response = Response.redirect(
      'https://app.example.test/login?error=OAuthAccountNotLinked',
      302,
    );
    const request = new Request('https://api.example.test/auth/callback/google', {
      headers: { cookie: `authjs.callback-url=${encodeURIComponent(callbackUrl)}` },
    });

    const location = new URL(
      redirectDesktopAuthorizationError(response, request)!.headers.get('location')!,
    );
    expect(location.searchParams.get('error')).toBe('OAuthAccountNotLinked');
  });

  it('keeps cookies cleared by the failed callback response', async () => {
    const callbackUrl = await desktopCallbackUrl();
    const response = new Response(null, {
      status: 302,
      headers: {
        location: 'https://app.example.test/login?error=OAuthAccountNotLinked',
        'set-cookie': 'authjs.callback-url=; Path=/; Max-Age=0',
      },
    });
    const request = new Request('https://api.example.test/auth/callback/google', {
      headers: { cookie: `authjs.callback-url=${encodeURIComponent(callbackUrl)}` },
    });

    const redirected = redirectDesktopAuthorizationError(response, request);

    expect(redirected?.status).toBe(303);
    expect(redirected?.headers.get('set-cookie')).toContain(
      'authjs.callback-url=; Path=/; Max-Age=0',
    );
  });

  it('keeps the Workbench error page for non-desktop native clients', async () => {
    const callbackUrl = await desktopCallbackUrl({ clientId: 'provon-cli' });
    const response = Response.redirect('https://app.example.test/login?error=AccessDenied', 302);
    const request = new Request('https://api.example.test/auth/callback/google', {
      headers: { cookie: `authjs.callback-url=${encodeURIComponent(callbackUrl)}` },
    });

    expect(redirectDesktopAuthorizationError(response, request)).toBeNull();
  });

  it('ignores non-loopback redirect targets and responses without an error', async () => {
    const callbackUrl = await desktopCallbackUrl({
      redirectUri: 'https://attacker.example/callback',
    });
    const failed = Response.redirect('https://app.example.test/login?error=AccessDenied', 302);
    const request = new Request('https://api.example.test/auth/callback/google', {
      headers: { cookie: `authjs.callback-url=${encodeURIComponent(callbackUrl)}` },
    });
    expect(redirectDesktopAuthorizationError(failed, request)).toBeNull();

    const success = Response.redirect('https://app.example.test/authorize', 302);
    expect(redirectDesktopAuthorizationError(success, request)).toBeNull();
  });
});

async function desktopCallbackUrl(
  overrides: { clientId?: string; redirectUri?: string } = {},
): Promise<string> {
  const authorize = new URL('https://app.example.test/authorize');
  authorize.searchParams.set('client_id', overrides.clientId ?? 'provon-desktop');
  authorize.searchParams.set(
    'redirect_uri',
    overrides.redirectUri ?? 'http://127.0.0.1:4123/callback',
  );
  authorize.searchParams.set('state', 'abcdefghijklmnop');
  authorize.searchParams.set('code_challenge', await createPkceChallenge(VERIFIER));
  authorize.searchParams.set('code_challenge_method', 'S256');
  return authorize.toString();
}
