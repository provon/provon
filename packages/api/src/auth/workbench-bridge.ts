import {
  SIGN_IN_UI_PATH,
  WORKSPACE_SESSION_PATH,
  isProtectedWorkbenchPath,
} from '@provon/auth/paths';
import { isApiOwnedPathname } from '../http/api-owned-path.js';
import { applySetCookieHeaders, type CookieWriter } from '../http/cookies.js';
import { withRequestWorkspaceSession } from './request-workspace-session.js';
import type { Session } from './types.js';

export const WORKBENCH_API_FETCH_PROPERTY = '__provonWorkbenchApiFetch' as const;

export interface WorkbenchApiFetchBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkbenchBridgeEvent {
  url: URL;
  request: Request;
  locals: {
    auth?: () => Promise<Session | null>;
    session?: Session | null;
  };
  cookies: CookieWriter;
}

export interface WorkbenchApiBridgeOptions {
  apiOrigin?: string;
  apiFetch?: WorkbenchApiFetchBinding;
  fetch?: typeof fetch;
}

export async function handleWorkbenchRequest(
  event: WorkbenchBridgeEvent,
  resolve: (event: WorkbenchBridgeEvent) => Response | Promise<Response>,
  options: WorkbenchApiBridgeOptions,
): Promise<Response> {
  installWorkbenchSession(event, options);
  if (isProtectedWorkbenchPath(event.url.pathname)) {
    const session = await event.locals.auth?.();
    if (!session?.user?.id) {
      return Response.redirect(workbenchSignInRedirectUrl(event.url), 303);
    }
  }
  return resolve(event);
}

export function workbenchApiFetchBindingFromPlatform(
  platform: unknown,
): WorkbenchApiFetchBinding | undefined {
  if (!isRecord(platform)) return undefined;
  const request = platform.req;
  if (!isRecord(request)) return undefined;
  const binding = request[WORKBENCH_API_FETCH_PROPERTY];
  return isApiFetchBinding(binding) ? binding : undefined;
}

export function workbenchApiOriginFromPlatform(platform: unknown): string | undefined {
  if (!isRecord(platform) || !isRecord(platform.env)) return undefined;
  const value = platform.env.PROVON_API_ORIGIN;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function installWorkbenchSession(
  event: WorkbenchBridgeEvent,
  options: WorkbenchApiBridgeOptions,
): void {
  let sessionPromise: Promise<Session | null> | undefined;
  event.locals.auth = async () => {
    sessionPromise ??= loadWorkbenchSession(event, options);
    const session = await sessionPromise;
    event.locals.session = session;
    return session;
  };
}

export async function loadWorkbenchSession(
  event: WorkbenchBridgeEvent,
  options: WorkbenchApiBridgeOptions,
): Promise<Session | null> {
  const response = await fetchWorkbenchApi(
    event,
    new Request(new URL(WORKSPACE_SESSION_PATH, event.url.origin), {
      headers: event.request.headers,
    }),
    options,
  );
  applySetCookieHeaders(event.cookies, response);
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as Session | null;
  return body && typeof body === 'object' ? body : null;
}

export async function bridgeWorkbenchApiRequest(
  event: WorkbenchBridgeEvent,
  request: Request,
  options: WorkbenchApiBridgeOptions,
  fallbackFetch: typeof fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== event.url.origin || !isApiOwnedPathname(url.pathname)) {
    return fallbackFetch(request);
  }
  const response = await fetchWorkbenchApi(
    event,
    inheritRequestCookie(event.request, request),
    options,
    fallbackFetch,
  );
  applySetCookieHeaders(event.cookies, response);
  return response;
}

export async function fetchWorkbenchApi(
  event: WorkbenchBridgeEvent,
  request: Request,
  options: WorkbenchApiBridgeOptions,
  fallbackFetch: typeof fetch = fetch,
): Promise<Response> {
  const fetchImpl = options.fetch ?? fallbackFetch;
  if (options.apiOrigin) {
    const sourceUrl = new URL(request.url);
    const remoteUrl = new URL(`${sourceUrl.pathname}${sourceUrl.search}`, options.apiOrigin);
    return fetchImpl(
      createTrustedWorkbenchApiRequest(request, event.url.origin, remoteUrl.origin, remoteUrl),
    );
  }
  if (options.apiFetch) {
    const requestOrigin = new URL(request.url).origin;
    const bridgedRequest = createTrustedWorkbenchApiRequest(
      request,
      event.url.origin,
      requestOrigin,
    );
    return options.apiFetch.fetch(requestWithWorkspaceSession(event, bridgedRequest));
  }
  throw new Error('Workbench API bridge is not configured by the deployment Host.');
}

export function workbenchSignInRedirectUrl(url: URL): string {
  const callbackUrl = `${url.pathname}${url.search}`;
  const signIn = new URL(SIGN_IN_UI_PATH, url.origin);
  if (callbackUrl !== '/') signIn.searchParams.set('callbackUrl', callbackUrl);
  return signIn.toString();
}

function requestWithWorkspaceSession(event: WorkbenchBridgeEvent, request: Request): Request {
  const user = event.locals.session?.user;
  return user?.id ? withRequestWorkspaceSession(request, user) : request;
}

function inheritRequestCookie(source: Request, request: Request): Request {
  if (request.headers.has('cookie')) return request;
  const cookie = source.headers.get('cookie');
  if (!cookie) return request;

  const headers = new Headers(request.headers);
  headers.set('cookie', cookie);
  return new Request(request, { headers });
}

function createTrustedWorkbenchApiRequest(
  request: Request,
  sourceOrigin: string,
  targetOrigin: string,
  targetUrl: URL | string = request.url,
): Request {
  const forwarded = new Request(targetUrl, request);
  const origin = forwarded.headers.get('origin');
  const publicUrl = new URL(sourceOrigin);
  const headers = forwarded.headers;
  headers.set('x-forwarded-host', publicUrl.host);
  headers.set('x-forwarded-proto', publicUrl.protocol.slice(0, -1));

  if (origin && !sameOrigin(origin, sourceOrigin)) return forwarded;
  headers.set('origin', targetOrigin);
  if (headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
  return forwarded;
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function isApiFetchBinding(value: unknown): value is WorkbenchApiFetchBinding {
  return isRecord(value) && typeof value.fetch === 'function';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
