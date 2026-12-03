import { Auth, createActionURL, setEnvDefaults, type AuthConfig } from '@auth/core';
import { AUTH_BACKEND_BASE_PATH } from '@provon/auth/paths';
import type { AuthProviderEnvironment } from './auth-providers/index.js';
import { applySetCookieHeaders, type CookieWriter } from '../http/cookies.js';
import { stripAuthCallbackCookies } from './session-cookies.js';
import type { AuthEvent, Session } from './types.js';

export interface AuthRequestEvent extends AuthEvent {
  request: Request;
  url: URL;
  cookies: CookieWriter;
  locals: {
    auth?: () => Promise<Session | null>;
    getSession?: () => Promise<Session | null>;
  };
}

export async function getAuthSession(
  event: AuthRequestEvent,
  config: AuthConfig,
  env: AuthProviderEnvironment,
): Promise<Session | null> {
  config.basePath ??= AUTH_BACKEND_BASE_PATH;
  setEnvDefaults(env, config);

  const sessionUrl = createActionURL(
    'session',
    event.url.protocol,
    event.request.headers,
    env,
    config,
  );
  const request = new Request(sessionUrl, {
    headers: { cookie: stripAuthCallbackCookies(event.request.headers.get('cookie') ?? '') },
  });
  const response = await Auth(request, config);
  applySetCookieHeaders(event.cookies, response, {
    shouldApply: (cookie) => !cookie.name.endsWith('callback-url'),
  });

  const data = (await response.json()) as Session | { message?: string } | null;
  if (!data || !Object.keys(data).length) return null;
  if (response.status === 200) return data as Session;
  throw new Error('message' in data && data.message ? data.message : 'Unable to load auth session');
}
