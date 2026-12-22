import { describe, expect, it } from 'vitest';
import { desktopAuthorizationFromCallback } from './desktop-authorization';

function callbackUrl(params: Record<string, string> = {}): string {
  const search = new URLSearchParams({
    client_id: 'provon-desktop',
    redirect_uri: 'http://127.0.0.1:4123/callback',
    state: 'abcdefghijklmnop',
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
    provider: 'google',
    ...params,
  });
  return `/authorize?${search.toString()}`;
}

describe('desktopAuthorizationFromCallback', () => {
  it('builds loopback cancel and failure URLs for a desktop authorization request', () => {
    const authorization = desktopAuthorizationFromCallback(callbackUrl());
    const cancel = new URL(authorization!.cancelUrl);
    expect(cancel.origin + cancel.pathname).toBe('http://127.0.0.1:4123/callback');
    expect(cancel.searchParams.get('error')).toBe('access_denied');
    expect(cancel.searchParams.get('state')).toBe('abcdefghijklmnop');
    const failure = new URL(authorization!.failureUrl);
    expect(failure.searchParams.get('error')).toBe('signin_failed');
  });

  it('ignores ordinary sign-in callbacks, other clients, and non-loopback targets', () => {
    expect(desktopAuthorizationFromCallback('/projects/demo')).toBeNull();
    expect(desktopAuthorizationFromCallback(callbackUrl({ client_id: 'provon-cli' }))).toBeNull();
    expect(
      desktopAuthorizationFromCallback(
        callbackUrl({ redirect_uri: 'https://attacker.example/cb' }),
      ),
    ).toBeNull();
    expect(desktopAuthorizationFromCallback(callbackUrl({ state: '' }))).toBeNull();
  });
});
