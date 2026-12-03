import { Hono, type MiddlewareHandler } from 'hono';
import { requestBodyLimitMiddleware } from './body-limit.js';
import { ApiError, apiErrorResponse, jsonErrorResponse } from './responses.js';
import { serverTimingMiddleware } from './server-timing.js';
import { serializeSetCookie, type CookieOptions } from '../cookies.js';

export interface PendingResponseCookie {
  name: string;
  value: string;
  options: CookieOptions;
}

/**
 * Supplies cookies that a completed request needs flushed onto its response.
 *
 * Returning `undefined` means nothing was resolved for this request, so no
 * headers are appended. This hook is deliberately auth-agnostic: `identity/`
 * adapts its session provider to this shape, which keeps the HTTP shell free of
 * any dependency on authentication code.
 */
export type PendingResponseCookieSource = (
  request: Request,
) => Promise<readonly PendingResponseCookie[]> | undefined;

export interface CreateBaseAppOptions {
  version?: string;
  deploymentTarget?: string;
  accessContext?: string;
  pendingResponseCookies?: PendingResponseCookieSource;
  trustedBrowserOrigins?: readonly string[];
}

/**
 * Creates the framework shell shared by every API composition.
 *
 * Feature routes are mounted by runtime-specific composition roots. Keeping
 * this factory feature-free makes the mounted Hono routes the API manifest.
 */
export function createBaseApp(opts: CreateBaseAppOptions = {}): Hono {
  const app = new Hono();
  const trustedBrowserOrigins = normalizeOrigins(opts.trustedBrowserOrigins);

  app.onError((error, c) => {
    if (error instanceof ApiError) return apiErrorResponse(error);
    console.error(
      '[api] request failed',
      {
        method: c.req.method,
        pathname: new URL(c.req.url).pathname,
        deploymentTarget: opts.deploymentTarget ?? 'unspecified',
        accessContext: opts.accessContext ?? 'server',
      },
      error,
    );

    return c.json(
      {
        error: {
          code: 'INTERNAL',
          message: 'Internal Server Error',
          details: {},
        },
      },
      500,
    );
  });
  app.notFound(() => jsonErrorResponse(404, 'NOT_FOUND', 'Route not found'));

  app.use('*', serverTimingMiddleware());
  app.use('*', browserCorsMiddleware(trustedBrowserOrigins));
  app.use('*', sessionCsrfMiddleware(trustedBrowserOrigins));
  if (opts.pendingResponseCookies) {
    const pendingResponseCookies = opts.pendingResponseCookies;
    app.use('*', async (c, next) => {
      await next();
      const pending = pendingResponseCookies(c.req.raw);
      if (!pending) return;
      for (const cookie of await pending) {
        c.header('set-cookie', serializeSetCookie(cookie.name, cookie.value, cookie.options), {
          append: true,
        });
      }
    });
  }
  app.use('*', requestBodyLimitMiddleware());

  app.get('/healthz', (c) =>
    c.json({
      status: 'ok' as const,
      version: opts.version ?? '0.0.1',
      deploymentTarget: opts.deploymentTarget ?? 'unspecified',
      accessContext: opts.accessContext ?? 'server',
    }),
  );

  return app;
}

function browserCorsMiddleware(trustedOrigins: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    const origin = normalizedOrigin(c.req.raw.headers.get('origin'));
    if (!origin || !trustedOrigins.has(origin)) {
      await next();
      return;
    }

    if (c.req.method.toUpperCase() === 'OPTIONS') {
      c.header('access-control-allow-origin', origin);
      c.header('access-control-allow-credentials', 'true');
      c.header('vary', 'Origin', { append: true });
      c.header('access-control-allow-methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
      c.header('access-control-allow-headers', 'authorization,content-type,x-auth-return-redirect');
      c.header('access-control-max-age', '86400');
      return c.body(null, 204);
    }

    await next();
    c.res.headers.set('access-control-allow-origin', origin);
    c.res.headers.set('access-control-allow-credentials', 'true');
    c.res.headers.set(
      'access-control-expose-headers',
      'content-disposition,location,server-timing,x-provon-request-id,x-provon-rerun-trace-id',
    );
    c.res.headers.append('vary', 'Origin');
  };
}

function sessionCsrfMiddleware(trustedOrigins: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    const request = c.req.raw as Request;
    const pathname = new URL(request.url).pathname;
    const method = request.method.toUpperCase();
    const isMutation =
      method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    const hasCookie = Boolean(request.headers.get('cookie'));
    const hasBearer = /^Bearer\s+/i.test(request.headers.get('authorization') ?? '');
    if (isMutation && pathname.startsWith('/v1/') && hasCookie && !hasBearer) {
      const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
      const origin = request.headers.get('origin');
      const trustedOrigin = normalizedOrigin(origin);
      const originIsTrusted = Boolean(trustedOrigin && trustedOrigins.has(trustedOrigin));
      if (
        (fetchSite === 'cross-site' && !originIsTrusted) ||
        (origin !== null && !sameOrigin(origin, new URL(request.url).origin) && !originIsTrusted)
      ) {
        return jsonErrorResponse(403, 'FORBIDDEN', 'Cross-site session request rejected');
      }
    }
    await next();
  };
}

function normalizeOrigins(origins: readonly string[] | undefined): ReadonlySet<string> {
  return new Set(origins?.flatMap((origin) => normalizedOrigin(origin) ?? []) ?? []);
}

function normalizedOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function sameOrigin(origin: string, requestOrigin: string): boolean {
  try {
    return new URL(origin).origin === requestOrigin;
  } catch {
    return false;
  }
}
