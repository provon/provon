import { normalizeInternalAuthCallbackPath } from '@provon/auth/paths';
import { shouldExposeCallbackUrl, type AuthPageMode } from '$lib/auth/auth-page-url';
import { normalizeLastAuthMethod, LAST_AUTH_METHOD_COOKIE } from '$lib/auth/last-auth-method';
import { readBrowserCookie } from '$lib/auth/browser-cookies';
import { ApiClient } from '$lib/api/client';
import { listEnabledAuthProviders } from '$lib/api/auth';
import type { Load } from '@sveltejs/kit';

export function createAuthPageLoad(mode: AuthPageMode): Load<Record<string, string>> {
  return async ({ fetch, url }) => {
    const requestedCallbackUrl = normalizeInternalAuthCallbackPath(
      url.searchParams.get('callbackUrl'),
    );
    const callbackUrl = requestedCallbackUrl ?? '/';
    const { providers, ssoProviders } = await listEnabledAuthProviders(new ApiClient({ fetch }));
    return {
      callbackUrl,
      callbackUrlExplicit: shouldExposeCallbackUrl(requestedCallbackUrl),
      provider: url.searchParams.get('provider') ?? '',
      email: url.searchParams.get('email') ?? '',
      mode,
      verification: url.searchParams.get('verification') ?? '',
      reset: url.searchParams.get('reset') === '1',
      verified: url.searchParams.get('verified') === '1',
      error: url.searchParams.get('error') ?? '',
      providers,
      ssoProviders,
      lastAuthMethod: normalizeLastAuthMethod(readBrowserCookie(LAST_AUTH_METHOD_COOKIE)),
    };
  };
}
