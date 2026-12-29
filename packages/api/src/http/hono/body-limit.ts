import { USER_ACCESS_REVOCATION_PATH, USER_ACCESS_TOKEN_PATH } from '@provon/auth/paths';
import type { MiddlewareHandler } from 'hono';

export const DEFAULT_API_BODY_LIMIT_BYTES = 1024 * 1024;
export const PUBLIC_AUTH_BODY_LIMIT_BYTES = 64 * 1024;
export const AUTH_PROTOCOL_BODY_LIMIT_BYTES = 1024 * 1024;
/** Synchronous pending tool-call guard decisions. */
export const GUARD_BODY_LIMIT_BYTES = 512 * 1024;
/** Task messages accept up to four 5 MiB images plus multipart overhead. */
export const TASK_MESSAGE_BODY_LIMIT_BYTES = 24 * 1024 * 1024;

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const OTLP_INGEST_ROUTE = /^\/v1\/(?:traces|logs|metrics)$/;
const GUARD_ROUTE = /^\/v1\/guard(?:\/|$)|^\/v1\/projects\/[^/]+\/guard$/;
const TASK_MESSAGE_ROUTE =
  /^\/v1\/projects\/[^/]+\/tasks(?:\/[^/]+\/(?:comments|request-changes|continue|questions\/[^/]+\/answer))?$/;
const PUBLIC_AUTH_BODY_LIMIT_PATHS: ReadonlySet<string> = new Set([
  '/v1/auth/email-verifications',
  '/v1/auth/email-verification-requests',
  '/v1/auth/registrations',
  '/v1/auth/password-resets',
  '/v1/auth/password-reset-requests',
  '/v1/auth/sessions',
  '/v1/auth/session',
  USER_ACCESS_TOKEN_PATH,
  USER_ACCESS_REVOCATION_PATH,
]);

export interface BodyLimitOptions {
  maxBytes: number;
}

export function requestBodyLimitMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const bounded = await capRequestBodyForRoute(c.req.raw);
    if (bounded instanceof Response) return bounded;
    if (bounded !== c.req.raw) {
      c.req.raw = bounded;
      c.req.bodyCache = {};
    }
    await next();
  };
}

export async function capRequestBodyForRoute(request: Request): Promise<Request | Response> {
  const maxBytes = bodyLimitForRoute(request);
  if (maxBytes === null) return request;
  return capRequestBody(request, { maxBytes });
}

export function bodyLimitForRoute(request: Request): number | null {
  if (!BODY_METHODS.has(request.method.toUpperCase())) return null;
  const pathname = new URL(request.url).pathname;
  if (pathname === '/auth' || pathname.startsWith('/auth/')) {
    return AUTH_PROTOCOL_BODY_LIMIT_BYTES;
  }
  if (!pathname.startsWith('/v1/')) return null;
  if (OTLP_INGEST_ROUTE.test(pathname)) return null;
  if (GUARD_ROUTE.test(pathname)) return GUARD_BODY_LIMIT_BYTES;
  if (TASK_MESSAGE_ROUTE.test(pathname)) return TASK_MESSAGE_BODY_LIMIT_BYTES;

  const publicAuthLimit = publicAuthBodyLimitForPath(pathname);
  if (publicAuthLimit !== null) return publicAuthLimit;
  return DEFAULT_API_BODY_LIMIT_BYTES;
}

export async function capRequestBody(
  request: Request,
  opts: BodyLimitOptions,
): Promise<Request | Response> {
  const declared = contentLength(request.headers);
  if (declared !== null && declared > opts.maxBytes) {
    return bodyTooLargeResponse(opts.maxBytes);
  }

  if (!request.body) return request;

  const body = await readBodyBytesWithLimit(request.body, opts.maxBytes);
  if (body instanceof Response) return body;
  return new Request(request, { body: body.buffer as ArrayBuffer });
}

export function bodyTooLargeResponse(maxBytes: number): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: `request body exceeds ${maxBytes} bytes`,
        details: {},
      },
    }),
    {
      status: 413,
      headers: { 'content-type': 'application/json' },
    },
  );
}

function publicAuthBodyLimitForPath(pathname: string): number | null {
  return PUBLIC_AUTH_BODY_LIMIT_PATHS.has(pathname) ? PUBLIC_AUTH_BODY_LIMIT_BYTES : null;
}

function contentLength(headers: Headers): number | null {
  const value = headers.get('content-length');
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

async function readBodyBytesWithLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | Response> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return bodyTooLargeResponse(maxBytes);
    }
    chunks.push(value);
  }

  return concatChunks(chunks, total);
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
