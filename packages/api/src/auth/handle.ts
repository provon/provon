import { Auth, isAuthAction, setEnvDefaults } from '@auth/core';
import { AUTH_BACKEND_BASE_PATH } from '@provon/auth/paths';
import { authPublicRequest, createAuthConfig, type CreateAuthConfigOptions } from './config.js';
import { projectAuthResponseToWorkbench } from './workbench-redirects.js';
import { withoutAuthCallbackCookies } from './session-cookies.js';
import type { CookieOptions } from '../http/cookies.js';
import { resolveRequestWorkspaceSession } from './request-workspace-session.js';
import { getAuthSession, type AuthRequestEvent } from './authjs-session.js';
import type { WorkspaceSessionProvider } from './workspace-session-provider.js';
import { enforceAuthRateLimit, type AuthRateLimiter } from './rate-limit.js';
import { redirectDesktopAuthorizationError } from './user-access-tokens/desktop-return.js';

export interface AuthRequestHandleInput {
  event: AuthRequestEvent;
  resolve(event: AuthRequestEvent): Response | Promise<Response>;
}

export function createAuthWorkspaceSessionProvider(
  options: CreateAuthConfigOptions,
): WorkspaceSessionProvider {
  const env = options.env ?? process.env;
  const { config } = createAuthConfig({ ...options, env });
  setEnvDefaults(env, config);

  const resolveWithCookies: NonNullable<WorkspaceSessionProvider['resolveWithCookies']> = async (
    request,
  ) => {
    const trustedUser = resolveRequestWorkspaceSession(request);
    if (trustedUser) {
      return {
        session: {
          user: trustedUser,
          expires: new Date(Date.now() + 30_000).toISOString(),
        },
        cookies: [],
      };
    }

    config.basePath ??= AUTH_BACKEND_BASE_PATH;
    setEnvDefaults(env, config);
    const publicRequest = authPublicRequest(request, env, config.trustHost === true);
    const cookies: Array<{ name: string; value: string; options: CookieOptions }> = [];
    const session = await getAuthSession(
      {
        request: publicRequest,
        url: new URL(publicRequest.url),
        cookies: {
          set(name, value, cookieOptions) {
            cookies.push({ name, value, options: cookieOptions });
          },
        },
        locals: {},
      },
      config,
      env,
    );
    return { session, cookies };
  };

  return {
    resolve: (request) => resolveWithCookies(request).then((resolution) => resolution.session),
    resolveWithCookies,
  };
}

export interface CreateAuthHandleOptions extends CreateAuthConfigOptions {
  /**
   * Rate limiter applied to the credential sign-in callback. AuthJS mounts the
   * callback as a public endpoint, so the chokepoint must be enforced here even
   * when callers bypass `POST /v1/auth/sessions`.
   */
  authRateLimiter?: AuthRateLimiter;
}

export function createAuthHandle(options: CreateAuthHandleOptions) {
  const env = options.env ?? process.env;
  const { config } = createAuthConfig({ ...options, env });
  setEnvDefaults(env, config);

  return {
    async handle({ event: incomingEvent, resolve }: AuthRequestHandleInput) {
      setEnvDefaults(env, config);
      const request = authPublicRequest(incomingEvent.request, env, config.trustHost === true);
      const event =
        request === incomingEvent.request
          ? incomingEvent
          : { ...incomingEvent, request, url: new URL(request.url) };
      let sessionPromise: ReturnType<typeof getAuthSession> | undefined;
      event.locals.auth ??= () => {
        sessionPromise ??= getAuthSession(event, config, env);
        return sessionPromise;
      };
      event.locals.getSession ??= event.locals.auth;

      const basePath = config.basePath ?? AUTH_BACKEND_BASE_PATH;

      const actionSegments = event.url.pathname.slice(basePath.length + 1).split('/');
      const action = actionSegments[0];
      if (action && isAuthAction(action) && event.url.pathname.startsWith(`${basePath}/`)) {
        if (
          action === 'callback' &&
          actionSegments[1] === 'credentials' &&
          event.request.method === 'POST'
        ) {
          const rateLimited = await enforceCredentialsSignInRateLimit(
            event.request,
            options.authRateLimiter,
          );
          if (rateLimited) return rateLimited;
        }
        const response = await Auth(requestForAuthAction(event.request, action), config);
        const projected = await projectAuthResponseToWorkbench(response, event.request, env);
        if (action === 'callback' && event.request.method === 'GET') {
          return redirectDesktopAuthorizationError(projected, event.request) ?? projected;
        }
        return projected;
      }

      return resolve(event);
    },
  };
}

/**
 * OAuth callbacks need the callback-url cookie written when authorization starts.
 * Other actions discard an old callback target before AuthJS handles a new request.
 */
export function requestForAuthAction(request: Request, action: string): Request {
  return action === 'callback' && request.method === 'GET'
    ? request
    : withoutAuthCallbackCookies(request);
}

/**
 * Enforces the same sign-in rate limit as `POST /v1/auth/sessions` directly at
 * the AuthJS credential callback, which is a public endpoint and would otherwise
 * accept unlimited password guesses. The body is read from a clone so AuthJS
 * still receives the untouched request; requests without a parsable form are
 * limited by client identity only.
 */
async function enforceCredentialsSignInRateLimit(
  request: Request,
  limiter: AuthRateLimiter | undefined,
): Promise<Response | null> {
  if (!limiter) return null;
  const form = await request
    .clone()
    .formData()
    .catch(() => null);
  const emailField = form?.get('email');
  const email = typeof emailField === 'string' ? emailField.trim().toLowerCase() : '';
  return enforceAuthRateLimit(limiter, 'credentials_sign_in', email, request);
}
