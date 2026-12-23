import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export const DESKTOP_CLIENT_ID = 'provon-desktop';
export const DESKTOP_AUTHORIZE_PATH = '/v1/auth/user-access/authorize';
export const DESKTOP_SESSION_EXCHANGE_PATH = '/v1/auth/user-access/session';
export const DEFAULT_SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000;
const SETTLED_CALLBACK_GRACE_MS = 2 * 60 * 1000;

const SIGN_IN_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Sign-in was cancelled in your browser.',
  AccessDenied: 'Sign-in was cancelled in your browser.',
  OAuthAccountNotLinked:
    'This email already belongs to an existing account. Sign in with your original method, then connect this provider from Settings → Security.',
  OAuthCallbackError: 'The provider could not complete sign-in. Please try again.',
  CallbackRouteError: 'The provider could not complete sign-in. Please try again.',
  InvalidCheck: 'The sign-in request expired or could not be verified. Please try again.',
  MissingCSRF: 'The sign-in request expired or could not be verified. Please try again.',
  Configuration: 'Sign-in is temporarily unavailable.',
  EMAIL_NOT_VERIFIED: 'Verify your email address before signing in.',
  signin_failed: 'Unable to start sign-in. Please try again.',
};

export function describeSignInError(value: string): string {
  const normalized = value.trim();
  if (SIGN_IN_ERROR_MESSAGES[normalized]) return SIGN_IN_ERROR_MESSAGES[normalized]!;
  if (normalized.toLowerCase().includes('timed out')) return 'Sign-in timed out. Try again.';
  return 'Unable to sign in. Please try again.';
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildDesktopAuthorizeUrl(input: {
  apiOrigin: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  providerId?: string;
}): string {
  const url = new URL(DESKTOP_AUTHORIZE_PATH, input.apiOrigin);
  url.searchParams.set('client_id', DESKTOP_CLIENT_ID);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  const providerId = input.providerId?.trim();
  if (providerId) url.searchParams.set('provider', providerId);
  return url.toString();
}

export type BrowserCallbackResult =
  | { ok: true; code: string }
  | { ok: false; error: string; mismatch?: boolean };

export function parseBrowserCallback(
  input: string | URL,
  expectedState: string,
): BrowserCallbackResult {
  let url: URL;
  try {
    url = typeof input === 'string' ? new URL(input) : input;
  } catch {
    return { ok: false, error: 'The sign-in response was not readable.' };
  }
  if (url.searchParams.get('state') !== expectedState) {
    return { ok: false, error: 'The sign-in response did not match this request.', mismatch: true };
  }
  const error = url.searchParams.get('error');
  if (error) {
    return {
      ok: false,
      error: url.searchParams.get('error_description') || error,
    };
  }
  const code = url.searchParams.get('code')?.trim() ?? '';
  if (!code)
    return { ok: false, error: 'The sign-in response did not include an authorization code.' };
  return { ok: true, code };
}

export interface DesktopSignInUser {
  email: string;
}

export async function exchangeDesktopCode(input: {
  apiOrigin: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchWithSession: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<DesktopSignInUser | null> {
  const response = await input.fetchWithSession(
    new URL(DESKTOP_SESSION_EXCHANGE_PATH, input.apiOrigin).toString(),
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: DESKTOP_CLIENT_ID,
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      }).toString(),
      credentials: 'include',
      redirect: 'error',
    },
  );
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Provon rejected the sign-in (HTTP ${response.status})${body ? `: ${body.slice(0, 160)}` : ''}`,
    );
  }
  const body = (await response.json().catch(() => null)) as {
    user?: { email?: unknown };
  } | null;
  const email = typeof body?.user?.email === 'string' ? body.user.email.trim() : '';
  return email ? { email } : null;
}

export interface BrowserSignInOptions {
  apiOrigin: string;
  providerId?: string;
  /** Hosted result page the browser lands on after the loopback exchange succeeds. */
  successUrl: string;
  openExternal(url: string): Promise<unknown> | unknown;
  fetchWithSession(url: string, init?: RequestInit): Promise<Response>;
  timeoutMs?: number;
}

export interface BrowserSignInHandle {
  readonly authorizeUrl: string;
  readonly completion: Promise<void>;
  reopen(): Promise<void>;
  cancel(): void;
}

/**
 * Starts the system-browser sign-in: the browser authorizes the native client
 * and redirects back to a loopback listener owned by this process. The
 * authorization code is exchanged through the Electron session so the
 * resulting Workbench cookie lands in the same isolated cookie jar the window
 * uses.
 */
export async function beginBrowserSignIn(
  options: BrowserSignInOptions,
): Promise<BrowserSignInHandle> {
  const state = randomBytes(32).toString('base64url');
  const pkce = createPkcePair();
  let resolveCompletion!: () => void;
  let rejectCompletion!: (error: Error) => void;
  const completion = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  // Callers may attach their handler a tick after the flow starts; keep a
  // rejection from surfacing as unhandled while still rejecting awaiters.
  void completion.catch(() => {});

  let settled = false;
  let serverClosed = false;
  let settledMessage = 'This sign-in request has already completed.';
  let timer: NodeJS.Timeout | undefined = undefined;
  let redirectUri = '';
  let authorizeUrl = '';
  const server = createServer((request, response) => {
    void handleCallback(request, response);
  });

  const closeServer = (): void => {
    if (serverClosed) return;
    serverClosed = true;
    server.close();
  };

  const finish = (error?: Error): void => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    if (error) rejectCompletion(error);
    else resolveCompletion();
    if (error) {
      // Keep the loopback listener briefly so a stale browser tab that finishes
      // after cancellation or timeout gets a readable page instead of a
      // refused connection.
      settledMessage =
        'This sign-in request was cancelled or has expired. Return to Provon Desktop and try again.';
      server.unref();
      const closeTimer = setTimeout(closeServer, SETTLED_CALLBACK_GRACE_MS);
      closeTimer.unref?.();
    } else {
      closeServer();
    }
  };

  async function handleCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (request.method !== 'GET' || !request.url) {
        response.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Method not allowed');
        return;
      }
      if (redirectUri && request.headers.host !== new URL(redirectUri).host) {
        response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Forbidden');
        return;
      }
      const callbackUrl = new URL(request.url, redirectUri);
      if (callbackUrl.pathname !== '/callback') {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
      }
      if (settled) {
        respondHtml(response, 410, 'Sign-in request expired', settledMessage);
        return;
      }
      const parsed = parseBrowserCallback(callbackUrl, state);
      if (!parsed.ok) {
        const cancelled = parsed.error === 'access_denied' || parsed.error === 'AccessDenied';
        respondHtml(
          response,
          400,
          cancelled ? 'Sign-in cancelled' : 'Provon Desktop sign-in failed',
          describeSignInError(parsed.error),
        );
        if (parsed.mismatch) return;
        finish(new Error(parsed.error));
        return;
      }
      try {
        await exchangeDesktopCode({
          apiOrigin: options.apiOrigin,
          code: parsed.code,
          redirectUri,
          codeVerifier: pkce.verifier,
          fetchWithSession: options.fetchWithSession,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        respondHtml(response, 400, 'Provon Desktop sign-in failed', describeSignInError(message));
        finish(error instanceof Error ? error : new Error(message));
        return;
      }
      response.writeHead(303, {
        location: options.successUrl,
        'cache-control': 'no-store',
        pragma: 'no-cache',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      });
      response.end();
      finish();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!response.headersSent) {
        respondHtml(response, 500, 'Provon Desktop sign-in failed', describeSignInError(message));
      } else response.end();
      finish(error instanceof Error ? error : new Error(message));
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not start the local sign-in listener.');
  }
  redirectUri = `http://127.0.0.1:${address.port}/callback`;
  authorizeUrl = buildDesktopAuthorizeUrl({
    apiOrigin: options.apiOrigin,
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    ...(options.providerId ? { providerId: options.providerId } : {}),
  });

  const timeoutMs = options.timeoutMs ?? DEFAULT_SIGN_IN_TIMEOUT_MS;
  timer = setTimeout(() => finish(new Error('Sign-in timed out. Try again.')), timeoutMs);
  timer.unref?.();

  try {
    await options.openExternal(authorizeUrl);
  } catch (error) {
    finish(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }

  return {
    authorizeUrl,
    completion,
    reopen: async () => {
      if (settled) return;
      await options.openExternal(authorizeUrl);
    },
    cancel: () => finish(new Error('Sign-in cancelled.')),
  };
}

function respondHtml(
  response: ServerResponse,
  status: number,
  title: string,
  message: string,
): void {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    pragma: 'no-cache',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  });
  response.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
    <style>
      :root { color-scheme: light dark; --bg: #f9f9f9; --card: #ffffff; --fg: #0d0d0d; --muted: #5d5d5d; --border: rgb(0 0 0 / 10%); }
      @media (prefers-color-scheme: dark) { :root { --bg: #0d0d0d; --card: #171717; --fg: #f3f3f3; --muted: #a3a3a3; --border: rgb(255 255 255 / 12%); } }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif; }
      main { width: min(420px, 100%); padding: 32px; border: 1px solid var(--border); border-radius: 20px; background: var(--card); }
      h1 { margin: 0 0 8px; font-size: 1.25rem; font-weight: 500; letter-spacing: -0.01em; }
      p { margin: 0; color: var(--muted); line-height: 1.5; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
    </main>
  </body>
</html>`);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
