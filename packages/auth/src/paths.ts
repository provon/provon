/**
 * Top-level Workbench authentication UI routes.
 *
 * Auth pages live at the root rather than under a nested `/login/*` prefix,
 * matching the convention used by GitHub, Vercel and Auth0: the sign-in page
 * owns `/login`, while every other authentication action gets its own
 * top-level route. Authentication failures are presented on the sign-in page
 * via its `?error=...` query string instead of a dedicated error route.
 */
export const SIGN_IN_UI_PATH = '/login';
export const SIGN_UP_UI_PATH = '/signup';
export const CHECK_EMAIL_UI_PATH = '/check-email';
export const FORGOT_PASSWORD_UI_PATH = '/forgot-password';
export const RESET_PASSWORD_UI_PATH = '/reset-password';
export const VERIFY_EMAIL_UI_PATH = '/verify-email';
export const INVITATION_UI_PATH = '/invite';
export const USER_AUTHORIZATION_UI_PATH = '/authorize';

export const AUTH_BACKEND_BASE_PATH = '/auth';
export const WORKSPACE_SESSION_PATH = '/_workspace/session';
export const USER_AUTHORIZATION_PATH = '/v1/auth/user-access/authorize';
export const USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH = '/v1/auth/user-access/switch-account';
export const USER_ACCESS_TOKEN_PATH = '/v1/auth/user-access/token';
export const USER_SESSION_EXCHANGE_PATH = '/v1/auth/user-access/session';
export const USER_ACCESS_REVOCATION_PATH = '/v1/auth/user-access/revoke';
/** Browser page the user-access OAuth flow returns to before resuming authorization. */
export const USER_AUTHORIZATION_RETURN_PATH = USER_AUTHORIZATION_UI_PATH;

export function verifyEmailPath(token: string): string {
  return `${VERIFY_EMAIL_UI_PATH}/${encodeURIComponent(token)}`;
}

export function resetPasswordPath(token: string): string {
  return `${RESET_PASSWORD_UI_PATH}/${encodeURIComponent(token)}`;
}

export function organizationInvitationPath(token: string): string {
  return `${INVITATION_UI_PATH}/${encodeURIComponent(token)}`;
}

declare const internalAuthCallbackPathBrand: unique symbol;

export type InternalAuthCallbackPath = string & {
  readonly [internalAuthCallbackPathBrand]: true;
};

/**
 * Maps an AuthJS backend page segment (served under {@link AUTH_BACKEND_BASE_PATH})
 * to its top-level Workbench UI route. The sign-in page also receives AuthJS
 * `error` redirects, which carry the error code in the query string.
 */
const AUTH_BACKEND_PAGE_SEGMENTS: Readonly<Record<string, string>> = {
  'sign-in': SIGN_IN_UI_PATH,
  'sign-up': SIGN_UP_UI_PATH,
  'check-email': CHECK_EMAIL_UI_PATH,
  error: SIGN_IN_UI_PATH,
  'forgot-password': FORGOT_PASSWORD_UI_PATH,
  invite: INVITATION_UI_PATH,
  'reset-password': RESET_PASSWORD_UI_PATH,
  'user-authorization': USER_AUTHORIZATION_UI_PATH,
  'verify-email': VERIFY_EMAIL_UI_PATH,
};

/** UI routes that carry a dynamic remainder (typically a single token segment). */
const AUTH_UI_DYNAMIC_PREFIXES: readonly string[] = [
  INVITATION_UI_PATH,
  RESET_PASSWORD_UI_PATH,
  VERIFY_EMAIL_UI_PATH,
];

const AUTH_UI_STATIC_PATHS = new Set<string>([
  SIGN_IN_UI_PATH,
  SIGN_UP_UI_PATH,
  CHECK_EMAIL_UI_PATH,
  FORGOT_PASSWORD_UI_PATH,
  RESET_PASSWORD_UI_PATH,
  VERIFY_EMAIL_UI_PATH,
  INVITATION_UI_PATH,
  USER_AUTHORIZATION_UI_PATH,
]);

function authPath(basePath: string, path: string): string {
  return `${normalizeBasePath(basePath)}/${path.replace(/^\/+/, '')}`;
}

export function authBackendPath(path: string): string {
  return authPath(AUTH_BACKEND_BASE_PATH, path);
}

export function isAuthBackendRoute(pathname: string, basePath = AUTH_BACKEND_BASE_PATH): boolean {
  const normalizedBasePath = normalizeBasePath(basePath);
  return pathname === normalizedBasePath || pathname.startsWith(`${normalizedBasePath}/`);
}

/** Whether a pathname is a top-level Workbench authentication UI page. */
export function isAuthUiRoute(pathname: string): boolean {
  if (AUTH_UI_STATIC_PATHS.has(pathname)) return true;
  return AUTH_UI_DYNAMIC_PREFIXES.some((prefix) => pathname.startsWith(`${prefix}/`));
}

/** Workbench UI paths that require an authenticated workspace session. */
export function isProtectedWorkbenchPath(pathname: string): boolean {
  return ['/projects', '/settings', '/organizations', '/onboarding'].some(
    (root) => pathname === root || pathname.startsWith(`${root}/`),
  );
}

/** Health probe served by the API process. */
export const API_HEALTH_PATH = '/healthz';
/** Primary JSON API prefix. */
export const API_V1_PREFIX = '/v1';
/** OpenAI-compatible gateway endpoint prefix. */
export const GATEWAY_API_PREFIX = '/gateway/v1';
/** MCP endpoint prefix. */
export const MCP_API_PREFIX = '/mcp/v1';

function isPrefixedOrExact(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Whether a pathname is owned by a backend API surface rather than the
 * Workbench static UI. The API Workbench bridge and every Host's proxy/Vite
 * configuration share this predicate so they split traffic identically.
 */
export function isApiOwnedPathname(pathname: string): boolean {
  return (
    pathname === API_HEALTH_PATH ||
    isPrefixedOrExact(pathname, API_V1_PREFIX) ||
    isPrefixedOrExact(pathname, GATEWAY_API_PREFIX) ||
    isPrefixedOrExact(pathname, MCP_API_PREFIX) ||
    isAuthBackendRoute(pathname) ||
    pathname === WORKSPACE_SESSION_PATH
  );
}

/**
 * Resolve a same-origin authentication page pathname to its top-level
 * Workbench UI route:
 * - a backend AuthJS page (`/auth/<segment>/...`) is projected to its UI route;
 * - a pathname that is already a top-level auth UI page is returned unchanged;
 * - anything else returns `null`.
 *
 * Query string and hash are not part of the pathname and stay the caller's
 * responsibility.
 */
export function resolveAuthUiPathname(pathname: string): string | null {
  if (isAuthUiRoute(pathname)) return pathname;

  const prefix = `${AUTH_BACKEND_BASE_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;

  const remainder = pathname.slice(prefix.length);
  const separator = remainder.indexOf('/');
  const segment = separator === -1 ? remainder : remainder.slice(0, separator);
  const uiBasePath = AUTH_BACKEND_PAGE_SEGMENTS[segment];
  if (!uiBasePath) return null;
  return separator === -1 ? uiBasePath : `${uiBasePath}${remainder.slice(separator)}`;
}

export function normalizeInternalAuthCallbackPath(
  value: string | null | undefined,
): InternalAuthCallbackPath | null {
  if (!value || !value.startsWith('/')) return null;

  try {
    const baseUrl = new URL('https://auth-callback.provon.invalid');
    const callbackUrl = new URL(value, baseUrl);
    if (callbackUrl.origin !== baseUrl.origin) return null;
    return `${callbackUrl.pathname}${callbackUrl.search}${callbackUrl.hash}` as InternalAuthCallbackPath;
  } catch {
    return null;
  }
}

function normalizeBasePath(basePath: string): string {
  const trimmed = basePath.trim();
  if (!trimmed || trimmed === '/') return '';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

export function normalizeBaseUrl(value: string | undefined): string {
  return (value ?? 'http://localhost:3000').replace(/\/$/, '');
}
