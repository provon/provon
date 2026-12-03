/**
 * AuthJS session-cookie name configuration and callback-cookie filtering.
 *
 * Cookie header serialization/parsing lives in `http/cookies.ts`. Deployment
 * configuration supplies any session-cookie name override; this module only
 * validates it and leaves unconfigured cookie defaults to AuthJS.
 */

export const DEFAULT_SECURE_SESSION_COOKIE_NAME = '__Secure-authjs.session-token';

const SECURE_COOKIE_NAME_PATTERN = /^__Secure-[A-Za-z0-9_.-]+$/;

export function authSessionCookieName(
  env: { PROVON_AUTH_SESSION_COOKIE_NAME?: string } | undefined,
): string | undefined {
  const configured = env?.PROVON_AUTH_SESSION_COOKIE_NAME?.trim();
  if (!configured) return undefined;
  if (!SECURE_COOKIE_NAME_PATTERN.test(configured)) {
    throw new Error(
      'Invalid PROVON_AUTH_SESSION_COOKIE_NAME: expected a Secure-prefixed token cookie name',
    );
  }
  return configured;
}

export function stripAuthCallbackCookies(header: string): string {
  return header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const separator = part.indexOf('=');
      const name = separator >= 0 ? part.slice(0, separator) : part;
      return !name.endsWith('callback-url');
    })
    .join('; ');
}

export function withoutAuthCallbackCookies(request: Request): Request {
  const cookie = request.headers.get('cookie');
  if (!cookie) return request;

  const headers = new Headers(request.headers);
  const strippedCookie = stripAuthCallbackCookies(cookie);
  if (strippedCookie) headers.set('cookie', strippedCookie);
  else headers.delete('cookie');

  return new Request(request, { headers });
}
