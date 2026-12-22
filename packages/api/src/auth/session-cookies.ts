/**
 * AuthJS session-cookie name configuration and callback-cookie filtering.
 *
 * Cookie header serialization/parsing lives in `http/cookies.ts`. Deployment
 * configuration supplies any session-cookie name override; this module only
 * validates it and leaves unconfigured cookie defaults to AuthJS.
 */

import type { CookieOptions } from '../http/cookies.js';

export const DEFAULT_SECURE_SESSION_COOKIE_NAME = '__Secure-authjs.session-token';

const SECURE_COOKIE_NAME_PATTERN = /^__Secure-[A-Za-z0-9_.-]+$/;

export interface AuthSessionCookieSettings {
  name: string;
  options: CookieOptions;
}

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

export function authCookieDomain(
  env: { PROVON_AUTH_COOKIE_DOMAIN?: string } | undefined,
): string | undefined {
  const value = env?.PROVON_AUTH_COOKIE_DOMAIN?.trim();
  if (!value) return undefined;
  return value.startsWith('.') ? value : `.${value}`;
}

/**
 * Cookie identity for a session token issued outside AuthJS's own sign-in
 * action (currently the desktop browser handoff). Mirrors the cookie AuthJS
 * reads: configured name/domain win, otherwise the secure default follows the
 * public request URL AuthJS resolves the action against.
 */
export function resolveAuthSessionCookie(
  env: { PROVON_AUTH_SESSION_COOKIE_NAME?: string; PROVON_AUTH_COOKIE_DOMAIN?: string } | undefined,
  publicRequestUrl: URL,
): AuthSessionCookieSettings {
  const configuredName = authSessionCookieName(env);
  const domain = authCookieDomain(env);
  const secure = Boolean(domain || configuredName) || publicRequestUrl.protocol === 'https:';
  const name =
    configuredName ??
    (domain || secure ? DEFAULT_SECURE_SESSION_COOKIE_NAME : 'authjs.session-token');
  return {
    name,
    options: {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure,
      ...(domain ? { domain } : {}),
    },
  };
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
