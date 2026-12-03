/**
 * Generic `Set-Cookie` / `Cookie` header primitives.
 *
 * These are transport-level concerns with no authentication semantics, so they
 * live in `http/` and may be used by any module. AuthJS-specific session cookie
 * behaviour lives in `identity/session-cookies.ts`.
 */

export interface CookieOptions {
  path: string;
  domain?: string;
  expires?: Date;
  httpOnly?: boolean;
  maxAge?: number;
  sameSite?: 'lax' | 'strict' | 'none';
  secure?: boolean;
}

export interface CookieWriter {
  set(name: string, value: string, options: CookieOptions): void;
}

export interface ParsedCookie {
  name: string;
  value: string;
  options: CookieOptions;
}

export interface ApplySetCookieHeadersOptions {
  shouldApply?: (cookie: ParsedCookie) => boolean;
}

export function serializeSetCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${value}`, `Path=${options.path || '/'}`];
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.trunc(options.maxAge)}`);
  if (options.sameSite) {
    parts.push(`SameSite=${options.sameSite[0]!.toUpperCase()}${options.sameSite.slice(1)}`);
  }
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function applySetCookieHeaders(
  cookies: CookieWriter,
  response: Response,
  options: ApplySetCookieHeadersOptions = {},
): void {
  for (const header of getSetCookieHeaders(response.headers)) {
    const cookie = parseSetCookieHeader(header);
    if (!cookie) continue;
    if (options.shouldApply && !options.shouldApply(cookie)) continue;
    cookies.set(cookie.name, cookie.value, cookie.options);
  }
}

export function getSetCookieHeaders(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (getSetCookie) return getSetCookie.call(headers);
  const header = headers.get('set-cookie');
  return header ? splitCombinedSetCookieHeader(header) : [];
}

function splitCombinedSetCookieHeader(header: string): string[] {
  const cookies: string[] = [];
  let start = 0;
  let inExpires = false;

  for (let index = 0; index < header.length; index += 1) {
    if (header.slice(index, index + 8).toLowerCase() === 'expires=') inExpires = true;
    const char = header[index];
    if (inExpires && char === ';') inExpires = false;
    if (char === ',' && !inExpires) {
      cookies.push(header.slice(start, index).trim());
      start = index + 1;
    }
  }

  cookies.push(header.slice(start).trim());
  return cookies.filter(Boolean);
}

export function parseSetCookieHeader(header: string): ParsedCookie | null {
  const [nameValue, ...attributeParts] = header.split(';');
  const separator = nameValue?.indexOf('=') ?? -1;
  if (separator <= 0 || !nameValue) return null;

  const options: CookieOptions = { path: '/' };
  for (const part of attributeParts) {
    const [rawName, ...rawValueParts] = part.trim().split('=');
    const name = rawName?.toLowerCase();
    const value = rawValueParts.join('=');
    if (!name) continue;

    if (name === 'path') options.path = value || '/';
    else if (name === 'domain' && value) options.domain = value;
    else if (name === 'expires' && value) options.expires = new Date(value);
    else if (name === 'httponly') options.httpOnly = true;
    else if (name === 'max-age') options.maxAge = Number(value);
    else if (name === 'secure') options.secure = true;
    else if (name === 'samesite') {
      const sameSite = parseSameSite(value);
      if (sameSite) options.sameSite = sameSite;
    }
  }

  return {
    name: nameValue.slice(0, separator),
    value: nameValue.slice(separator + 1),
    options,
  };
}

function parseSameSite(value: string): CookieOptions['sameSite'] | null {
  const normalized = value.toLowerCase();
  return normalized === 'lax' || normalized === 'strict' || normalized === 'none'
    ? normalized
    : null;
}
