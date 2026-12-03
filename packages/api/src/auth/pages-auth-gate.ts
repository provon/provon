import { SIGN_IN_UI_PATH, isProtectedWorkbenchPath } from '@provon/auth/paths';

/** Cloudflare Pages static-assets binding available to Pages Functions. */
export interface PagesAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface PagesAuthGateEnv {
  ASSETS: PagesAssetsBinding;
}

/**
 * Workbench paths that the Pages edge gate should intercept before serving the
 * SPA shell. `/` is included because the root route redirects into the workspace.
 */
export const pagesAuthGateRoutes = [
  '/',
  '/projects',
  '/projects/*',
  '/settings',
  '/settings/*',
  '/organizations',
  '/organizations/*',
  '/onboarding',
  '/onboarding/*',
] as const;

/**
 * Thin Pages Functions gate for protected Workbench routes.
 *
 * The shell is static and carries no server-rendered data, so the gate only
 * avoids serving it to visitors with no session cookie. The SPA route load
 * remains the authoritative session check and redirects expired or invalid
 * sessions after hydration; this avoids a second API round trip on every
 * protected document request.
 */
export function createPagesAuthGate() {
  return {
    async fetch(request: Request, env: PagesAuthGateEnv): Promise<Response> {
      const url = new URL(request.url);
      const gated = url.pathname === '/' || isProtectedWorkbenchPath(url.pathname);

      if (gated && !hasSessionCookie(request)) {
        return signInRedirect(url);
      }
      return serveAsset(request, env, url);
    },
  };
}

function hasSessionCookie(request: Request): boolean {
  const cookie = request.headers.get('cookie');
  if (!cookie) return false;
  return cookie.split(';').some((entry) => {
    const name = entry.split('=', 1)[0]?.trim() ?? '';
    return name === 'session-token' || name.endsWith('.session-token') || name.endsWith('_session');
  });
}

async function serveAsset(request: Request, env: PagesAuthGateEnv, url: URL): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  const method = request.method === 'GET' || request.method === 'HEAD';
  if (response.status !== 404 || !method) return response;
  // Client-side routing fallback for deep links without a matching static file.
  return env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
}

function signInRedirect(url: URL): Response {
  const target = new URL(SIGN_IN_UI_PATH, url.origin);
  const callbackUrl = `${url.pathname}${url.search}`;
  if (callbackUrl !== '/') target.searchParams.set('callbackUrl', callbackUrl);
  return Response.redirect(target.toString(), 303);
}
