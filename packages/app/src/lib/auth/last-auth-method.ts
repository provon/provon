/**
 * "Last used" sign-in hint.
 *
 * A non-sensitive UX cookie that records the auth method a user last completed
 * (`email`, `sso`, or an OAuth provider id such as `github` / `google`) so the
 * sign-in page can surface it first with a "Last used" marker. It carries no
 * authentication state and is intentionally readable/writable by the browser so
 * the OAuth redirect path can record it before leaving the page.
 */
export const LAST_AUTH_METHOD_COOKIE = 'provon_last_auth';

/** One year, in seconds. */
export const LAST_AUTH_METHOD_MAX_AGE = 60 * 60 * 24 * 365;

const LAST_AUTH_METHOD_PATTERN = /^[a-z0-9-]{1,32}$/;

export function normalizeLastAuthMethod(value: string | null | undefined): string | null {
  if (!value) return null;
  return LAST_AUTH_METHOD_PATTERN.test(value) ? value : null;
}

/**
 * Record the last-used method from the browser, used by the OAuth/SSO redirect
 * path which leaves the page before any server action can run.
 */
export function rememberLastAuthMethodInBrowser(method: string): void {
  if (typeof document === 'undefined') return;
  const normalized = normalizeLastAuthMethod(method);
  if (!normalized) return;
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${LAST_AUTH_METHOD_COOKIE}=${normalized}; Path=/; Max-Age=${LAST_AUTH_METHOD_MAX_AGE}; SameSite=Lax${secure}`;
}
