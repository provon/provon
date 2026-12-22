import { PROVON_DESKTOP_CLIENT_ID, isLoopbackRedirectUri } from '@provon/auth/oauth/grant-store';
import {
  SIGN_IN_UI_PATH,
  USER_AUTHORIZATION_PATH,
  USER_AUTHORIZATION_UI_PATH,
} from '@provon/auth/paths';
import { getSetCookieHeaders } from '../../http/cookies.js';

const CALLBACK_URL_COOKIES = ['authjs.callback-url', '__Secure-authjs.callback-url'];
const AUTHORIZE_STATE_PATTERN = /^[A-Za-z0-9._~-]{16,256}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * When a browser OAuth callback fails during a desktop native-client
 * authorization, return the error to the loopback listener instead of the
 * Workbench sign-in page so the desktop app can show the failure immediately.
 */
export function redirectDesktopAuthorizationError(
  response: Response,
  request: Request,
): Response | null {
  const location = response.headers.get('location');
  if (!location) return null;
  let redirect: URL;
  try {
    redirect = new URL(location);
  } catch {
    return null;
  }
  const redirectError = redirect.searchParams.get('error');
  if (!redirectError || redirect.pathname !== SIGN_IN_UI_PATH) return null;
  const providerError = providerCallbackError(request.url);
  const error = providerError ?? redirectError;

  const callbackUrl = readCallbackUrlCookie(request.headers.get('cookie'));
  if (!callbackUrl) return null;
  let authorize: URL;
  try {
    authorize = new URL(callbackUrl, 'https://authorize.invalid');
  } catch {
    return null;
  }
  if (
    authorize.pathname !== USER_AUTHORIZATION_UI_PATH &&
    authorize.pathname !== USER_AUTHORIZATION_PATH
  ) {
    return null;
  }
  if (authorize.searchParams.get('client_id') !== PROVON_DESKTOP_CLIENT_ID) return null;

  const redirectUri = authorize.searchParams.get('redirect_uri') ?? '';
  const state = authorize.searchParams.get('state') ?? '';
  const codeChallenge = authorize.searchParams.get('code_challenge') ?? '';
  const codeChallengeMethod = authorize.searchParams.get('code_challenge_method') ?? '';
  if (
    !isLoopbackRedirectUri(redirectUri) ||
    !AUTHORIZE_STATE_PATTERN.test(state) ||
    !PKCE_CHALLENGE_PATTERN.test(codeChallenge) ||
    codeChallengeMethod !== 'S256'
  ) {
    return null;
  }

  const loopback = new URL(redirectUri);
  loopback.searchParams.set('error', error);
  loopback.searchParams.set('state', state);
  const headers = new Headers({ location: loopback.toString(), 'cache-control': 'no-store' });
  for (const header of getSetCookieHeaders(response.headers)) headers.append('set-cookie', header);
  return new Response(null, { status: 303, headers });
}

function providerCallbackError(requestUrl: string): string | null {
  try {
    const error = new URL(requestUrl).searchParams.get('error')?.trim() ?? '';
    return /^[A-Za-z0-9._-]{1,64}$/.test(error) ? error : null;
  } catch {
    return null;
  }
}

function readCallbackUrlCookie(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    if (!CALLBACK_URL_COOKIES.includes(name)) continue;
    const raw = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}
