import type { AuthProviderSummary } from '@provon/api/auth/types';
import {
  SIGN_IN_UI_PATH,
  normalizeInternalAuthCallbackPath,
  type InternalAuthCallbackPath,
} from '@provon/auth/paths';
import { getDesktopHost } from '$lib/desktop-host';
import { rememberLastAuthMethodInBrowser } from './last-auth-method';
import { ApiClient } from '$lib/api/client';
import { signInWithCredentials, signOutWorkspace, startAuthProvider } from '$lib/api/auth';

/** Auth endpoints are root-scoped and always run in the browser. */
const authClient = new ApiClient({ scope: 'root' });

export type WorkspaceSignOutResult =
  | { ok: true; redirectTo: InternalAuthCallbackPath }
  | { ok: false; error: string; cancelled?: boolean };

const DEFAULT_SIGN_OUT_REDIRECT = normalizeInternalAuthCallbackPath(SIGN_IN_UI_PATH)!;

export async function signInToWorkspaceWithPassword(input: {
  email: string;
  password: string;
  callbackUrl?: string;
}): Promise<void> {
  const callbackUrl =
    normalizeInternalAuthCallbackPath(input.callbackUrl) ?? normalizeInternalAuthCallbackPath('/')!;
  const result = await signInWithCredentials(authClient, {
    email: input.email,
    password: input.password,
    callbackUrl,
  });
  rememberLastAuthMethodInBrowser('email');
  window.location.href = safePasswordSignInRedirect(result.redirectTo, callbackUrl);
}

function safePasswordSignInRedirect(redirectTo: string | undefined, fallback: string): string {
  if (redirectTo) {
    try {
      const target = new URL(redirectTo, window.location.href);
      const currentOrigin = window.location.origin || new URL(window.location.href).origin;
      if (target.origin === currentOrigin) return target.toString();
      const internalPath = normalizeInternalAuthCallbackPath(redirectTo);
      if (internalPath) return internalPath;
    } catch {
      // Fall through to the validated local callback.
    }
  }
  return fallback;
}

export async function startWorkspaceAuthProvider(
  provider: AuthProviderSummary,
  input: { callbackUrl?: string } = {},
): Promise<void> {
  const callbackUrl =
    normalizeInternalAuthCallbackPath(input.callbackUrl) ?? normalizeInternalAuthCallbackPath('/')!;
  const result = await startAuthProvider(authClient, provider.id, { callbackUrl });
  window.location.href = result.redirectTo;
}

export async function signOutOfWorkspace(
  input: { callbackUrl?: string } = {},
): Promise<WorkspaceSignOutResult> {
  const callbackUrl =
    normalizeInternalAuthCallbackPath(input.callbackUrl) ?? DEFAULT_SIGN_OUT_REDIRECT;
  const desktopHost = getDesktopHost();
  if (desktopHost?.prepareSignOut) {
    const proceed = await desktopHost.prepareSignOut();
    if (!proceed) return { ok: false, error: 'Sign out cancelled.', cancelled: true };
  }
  try {
    await signOutWorkspace(authClient, { callbackUrl });
    return { ok: true, redirectTo: callbackUrl };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to sign out',
    };
  }
}
