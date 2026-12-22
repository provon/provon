import { Hono, type Context } from 'hono';
import {
  AUTH_BACKEND_BASE_PATH,
  WORKSPACE_SESSION_PATH,
  SIGN_IN_UI_PATH,
  USER_AUTHORIZATION_PATH,
  USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH,
  authBackendPath,
  normalizeInternalAuthCallbackPath,
} from '@provon/auth/paths';
import {
  getSetCookieHeaders,
  parseSetCookieHeader,
  serializeSetCookie,
  type CookieOptions,
  type CookieWriter,
} from '../http/cookies.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import {
  getEnabledOAuthProviders,
  getEnabledSsoProviders,
  type AuthProviderEnvironment,
} from './auth-providers/index.js';
import type { AuthEvent, AuthHandle } from './types.js';
import {
  AuthRateLimiterUnavailableError,
  authRateLimitResponse,
  authRateLimiterUnavailableResponse,
  type AuthRateLimiter,
} from './rate-limit.js';

export interface CreateIdentityHttpRoutesOptions {
  authHandle: AuthHandle;
  authRateLimiter?: AuthRateLimiter;
  env?: AuthProviderEnvironment;
}

/**
 * Session, provider and AuthJS-backend endpoints.
 *
 * The sign-up and account-recovery half of `/v1/auth/*` lives in
 * `registration/routes.ts`, which needs no existing session and mounts
 * elsewhere; see that file for why the prefix is split.
 */
export function createIdentityHttpRoutes(options: CreateIdentityHttpRoutesOptions): Hono {
  const app = new Hono();
  const handleAuthRequest = (c: Context) =>
    runAuthHandle(c.req.raw, options, () => new Response('Not found', { status: 404 }));

  app.get(WORKSPACE_SESSION_PATH, async (c) => {
    return runAuthHandle(c.req.raw, options, async (event) => {
      const session = (await event.locals.auth?.()) ?? null;
      return Response.json(session ?? null);
    });
  });

  app.get('/v1/auth/providers', (c) => {
    const env = options.env ?? process.env;
    return c.json({
      providers: getEnabledOAuthProviders(env),
      ssoProviders: getEnabledSsoProviders(env),
    });
  });
  app.post('/v1/auth/sessions', (c) => credentialsSignIn(c.req.raw, options));
  app.post(USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH, (c) => switchBrowserAccount(c.req.raw, options));
  app.post('/v1/auth/providers/:providerId/authorizations', (c) =>
    providerSignIn(c.req.raw, c.req.param('providerId'), options),
  );
  app.delete('/v1/auth/session', (c) => workspaceSignOut(c.req.raw, options));

  app.all(AUTH_BACKEND_BASE_PATH, handleAuthRequest);
  app.all(`${AUTH_BACKEND_BASE_PATH}/*`, handleAuthRequest);

  return app;
}

async function credentialsSignIn(
  request: Request,
  options: CreateIdentityHttpRoutesOptions,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return jsonErrorResponse(400, 'INVALID_REQUEST', 'A JSON request body is required');
  const email = stringField(body, 'email').trim().toLowerCase();
  const password = stringField(body, 'password');
  if (!email || !password) {
    return jsonErrorResponse(400, 'INVALID_REQUEST', 'Email and password are required');
  }
  if (options.authRateLimiter) {
    let allowed: boolean;
    try {
      allowed = await options.authRateLimiter.allow({
        action: 'credentials_sign_in',
        identifier: email,
        request,
      });
    } catch (error) {
      if (error instanceof AuthRateLimiterUnavailableError) {
        return authRateLimiterUnavailableResponse('credentials_sign_in');
      }
      throw error;
    }
    if (!allowed) return authRateLimitResponse();
  }

  return runAuthAction(request, options, {
    actionPath: authBackendPath('callback/credentials'),
    callbackUrl: callbackPath(body.callbackUrl),
    fields: { email, password },
    failureStatus: 401,
    failureMessage: 'Unable to sign in with those credentials.',
  });
}

async function providerSignIn(
  request: Request,
  providerId: string,
  options: CreateIdentityHttpRoutesOptions,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return jsonErrorResponse(400, 'INVALID_REQUEST', 'A JSON request body is required');
  const env = options.env ?? process.env;
  const enabledProviderIds = new Set<string>([
    ...getEnabledOAuthProviders(env).map((provider) => provider.id),
    ...getEnabledSsoProviders(env).map((provider) => provider.id),
  ]);
  if (!enabledProviderIds.has(providerId)) {
    return jsonErrorResponse(404, 'AUTH_PROVIDER_NOT_FOUND', 'Authentication provider not found');
  }

  return runAuthAction(request, options, {
    actionPath: authBackendPath(`signin/${encodeURIComponent(providerId)}`),
    callbackUrl: callbackPath(body.callbackUrl),
    fields: {},
    failureStatus: 502,
    failureMessage: 'Unable to start sign in.',
  });
}

async function switchBrowserAccount(
  request: Request,
  options: CreateIdentityHttpRoutesOptions,
): Promise<Response> {
  const form = await request.formData().catch(() => null);
  const returnTo = safeAuthorizeReturnPath(
    typeof form?.get('return_to') === 'string' ? (form.get('return_to') as string) : '',
  );
  if (!returnTo) return new Response('Invalid request', { status: 400 });

  const signOut = await runAuthAction(request, options, {
    actionPath: authBackendPath('signout'),
    callbackUrl: SIGN_IN_UI_PATH,
    fields: {},
    failureStatus: 502,
    failureMessage: 'Unable to switch account.',
  });
  if (!signOut.ok) return signOut;

  const headers = new Headers({ location: returnTo, 'cache-control': 'no-store' });
  for (const header of getSetCookieHeaders(signOut.headers)) headers.append('set-cookie', header);
  return new Response(null, { status: 303, headers });
}

function safeAuthorizeReturnPath(value: string): string | null {
  if (!value.startsWith(`${USER_AUTHORIZATION_PATH}?`)) return null;
  try {
    const url = new URL(value, 'https://authorize.invalid');
    if (url.origin !== 'https://authorize.invalid' || url.pathname !== USER_AUTHORIZATION_PATH) {
      return null;
    }
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

async function workspaceSignOut(
  request: Request,
  options: CreateIdentityHttpRoutesOptions,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return jsonErrorResponse(400, 'INVALID_REQUEST', 'A JSON request body is required');
  return runAuthAction(request, options, {
    actionPath: authBackendPath('signout'),
    callbackUrl: callbackPath(body.callbackUrl, SIGN_IN_UI_PATH),
    fields: {},
    failureStatus: 502,
    failureMessage: 'Unable to sign out.',
  });
}

interface AuthActionRequest {
  actionPath: string;
  callbackUrl: string;
  fields: Record<string, string>;
  failureStatus: number;
  failureMessage: string;
}

async function runAuthAction(
  request: Request,
  options: CreateIdentityHttpRoutesOptions,
  action: AuthActionRequest,
): Promise<Response> {
  const csrfResponse = await runAuthHandle(
    authRequest(request, authBackendPath('csrf')),
    options,
    () => new Response('Not found', { status: 404 }),
  );
  const csrfBody = await readResponseJson(csrfResponse);
  const csrfToken = stringField(csrfBody, 'csrfToken');
  if (!csrfResponse.ok || !csrfToken) {
    return responseWithAuthCookies(
      jsonErrorResponse(502, 'AUTH_SESSION_FAILED', 'Unable to establish a secure auth session'),
      csrfResponse,
    );
  }

  const callbackUrl = absoluteWorkbenchCallback(request, action.callbackUrl);
  const authResponse = await runAuthHandle(
    authRequest(request, action.actionPath, {
      cookie: authCookieHeader(request, csrfResponse),
      body: new URLSearchParams({
        ...action.fields,
        callbackUrl,
        json: 'true',
        csrfToken,
      }),
    }),
    options,
    () => new Response('Not found', { status: 404 }),
  );
  const result = await readResponseJson(authResponse);
  const redirectTo = stringField(result, 'url') || action.callbackUrl;
  const authError = authErrorFromRedirect(redirectTo) || stringField(result, 'error');
  const response =
    authResponse.ok && !authError
      ? Response.json({ redirectTo })
      : jsonErrorResponse(action.failureStatus, authError || 'AUTH_FAILED', action.failureMessage);
  return responseWithAuthCookies(response, csrfResponse, authResponse);
}

function authRequest(
  source: Request,
  pathname: string,
  input: { cookie?: string; body?: URLSearchParams } = {},
): Request {
  const url = new URL(pathname, source.url);
  const headers = new Headers(source.headers);
  headers.delete('content-length');
  headers.set('accept', 'application/json');
  if (input.cookie) headers.set('cookie', input.cookie);
  if (input.body) {
    headers.set('content-type', 'application/x-www-form-urlencoded');
    headers.set('x-auth-return-redirect', '1');
  }
  return new Request(url, {
    method: input.body ? 'POST' : 'GET',
    headers,
    ...(input.body ? { body: input.body } : {}),
  });
}

function authCookieHeader(request: Request, response: Response): string {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  for (const header of getSetCookieHeaders(response.headers)) {
    const cookie = parseSetCookieHeader(header);
    if (cookie) cookies.set(cookie.name, cookie.value);
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

function responseWithAuthCookies(response: Response, ...authResponses: Response[]): Response {
  const headers = new Headers(response.headers);
  for (const authResponse of authResponses) {
    for (const header of getSetCookieHeaders(authResponse.headers)) {
      headers.append('set-cookie', header);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function absoluteWorkbenchCallback(request: Request, callbackUrl: string): string {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return new URL(callbackUrl, parsed.origin).toString();
      }
    } catch {
      // Fall through to the trusted forwarded/public request origin.
    }
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',', 1)[0]?.trim();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',', 1)[0]?.trim();
  if (forwardedHost && (forwardedProto === 'http' || forwardedProto === 'https')) {
    try {
      return new URL(callbackUrl, `${forwardedProto}://${forwardedHost}`).toString();
    } catch {
      // Fall through to the request origin.
    }
  }
  return new URL(callbackUrl, request.url).toString();
}

function callbackPath(value: unknown, fallback = '/'): string {
  return normalizeInternalAuthCallbackPath(typeof value === 'string' ? value : null) ?? fallback;
}

function authErrorFromRedirect(value: string): string {
  try {
    const params = new URL(value, 'https://auth.provon.invalid').searchParams;
    return params.get('code') === 'email_not_verified'
      ? 'EMAIL_NOT_VERIFIED'
      : (params.get('error') ?? '');
  } catch {
    return '';
  }
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = (await request.json()) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function readResponseJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value = (await response.clone().json()) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function stringField(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];
  return typeof fieldValue === 'string' ? fieldValue : '';
}

async function runAuthHandle(
  request: Request,
  options: CreateIdentityHttpRoutesOptions,
  resolve: (event: AuthEvent) => Response | Promise<Response>,
): Promise<Response> {
  const cookies = new ResponseCookieWriter();
  const event: AuthEvent = {
    request,
    url: new URL(request.url),
    cookies,
    locals: {},
  };
  const response = await options.authHandle({ event, resolve });
  return cookies.apply(response);
}

class ResponseCookieWriter implements CookieWriter {
  private readonly headers: string[] = [];

  set(name: string, value: string, options: CookieOptions): void {
    this.headers.push(serializeSetCookie(name, value, options));
  }

  apply(response: Response): Response {
    if (this.headers.length === 0) return response;
    const headers = new Headers(response.headers);
    for (const header of this.headers) headers.append('set-cookie', header);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}
