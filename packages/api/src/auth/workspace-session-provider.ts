import type { AuthHandle, Session } from './types.js';
import type { CookieOptions } from '../http/cookies.js';

export interface WorkspaceSessionCookie {
  name: string;
  value: string;
  options: CookieOptions;
}

export interface WorkspaceSessionResolution {
  session: Session | null;
  cookies: readonly WorkspaceSessionCookie[];
}

export interface WorkspaceSessionProvider {
  resolve(request: Request): Promise<Session | null>;
  resolveWithCookies?(request: Request): Promise<WorkspaceSessionResolution>;
}

const requestSessionCache = new WeakMap<
  WorkspaceSessionProvider,
  WeakMap<Request, Promise<WorkspaceSessionResolution>>
>();

export function resolveWorkspaceSession(
  provider: WorkspaceSessionProvider,
  request: Request,
): Promise<WorkspaceSessionResolution> {
  let providerCache = requestSessionCache.get(provider);
  if (!providerCache) {
    providerCache = new WeakMap();
    requestSessionCache.set(provider, providerCache);
  }
  let resolution = providerCache.get(request);
  if (!resolution) {
    resolution = provider.resolveWithCookies
      ? provider.resolveWithCookies(request)
      : provider.resolve(request).then((session) => ({ session, cookies: [] }));
    providerCache.set(request, resolution);
  }
  return resolution;
}

export function cachedWorkspaceSession(
  provider: WorkspaceSessionProvider,
  request: Request,
): Promise<WorkspaceSessionResolution> | undefined {
  return requestSessionCache.get(provider)?.get(request);
}

/**
 * Adapts a session provider to the HTTP shell's auth-agnostic cookie hook.
 *
 * Only sessions already resolved during the request produce cookies, so a
 * request that never touched the session writes no `Set-Cookie` header.
 */
export function pendingSessionCookieSource(
  provider: WorkspaceSessionProvider,
): (request: Request) => Promise<readonly WorkspaceSessionCookie[]> | undefined {
  return (request) => {
    const resolution = cachedWorkspaceSession(provider, request);
    return resolution?.then((resolved) => resolved.cookies);
  };
}

export function createWorkspaceSessionHandle(provider: WorkspaceSessionProvider): AuthHandle {
  return ({ event, resolve }) => {
    let sessionPromise: Promise<Session | null> | undefined;
    event.locals.auth ??= () => {
      sessionPromise ??= resolveWorkspaceSession(provider, event.request).then(
        (resolution) => resolution.session,
      );
      return sessionPromise;
    };
    event.locals.getSession ??= event.locals.auth;
    return resolve(event);
  };
}
