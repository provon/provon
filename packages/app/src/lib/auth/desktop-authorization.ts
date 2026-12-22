import { PROVON_DESKTOP_CLIENT_ID, isLoopbackRedirectUri } from '@provon/auth/oauth/grant-store';
import { USER_AUTHORIZATION_UI_PATH } from '@provon/auth/paths';

export interface DesktopAuthorizationRequest {
  /** Loopback URL that tells the desktop the browser sign-in was cancelled. */
  readonly cancelUrl: string;
  /** Loopback URL that tells the desktop the browser could not start sign-in. */
  readonly failureUrl: string;
}

/**
 * Recognizes the Workbench sign-in page reached from a desktop native-client
 * authorization request and builds the loopback URLs that hand control back
 * to the waiting desktop app.
 */
export function desktopAuthorizationFromCallback(
  callbackUrl: string | null | undefined,
): DesktopAuthorizationRequest | null {
  if (!callbackUrl) return null;
  let authorize: URL;
  try {
    authorize = new URL(callbackUrl, 'https://provon.invalid');
  } catch {
    return null;
  }
  if (authorize.pathname !== USER_AUTHORIZATION_UI_PATH) return null;
  if (authorize.searchParams.get('client_id') !== PROVON_DESKTOP_CLIENT_ID) return null;
  const redirectUri = authorize.searchParams.get('redirect_uri') ?? '';
  const state = authorize.searchParams.get('state') ?? '';
  if (!isLoopbackRedirectUri(redirectUri) || !state) return null;

  const loopback = (error: string): string => {
    const target = new URL(redirectUri);
    target.searchParams.set('error', error);
    target.searchParams.set('state', state);
    return target.toString();
  };
  return {
    cancelUrl: loopback('access_denied'),
    failureUrl: loopback('signin_failed'),
  };
}
