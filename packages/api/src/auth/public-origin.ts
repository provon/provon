const FORWARDED_HOST_HEADER = 'x-forwarded-host';
const FORWARDED_PORT_HEADER = 'x-forwarded-port';
const FORWARDED_PROTO_HEADER = 'x-forwarded-proto';

export interface TrustedPublicOriginPolicy {
  trustHost: boolean;
  allowedOrigins: readonly string[];
}

export function restoreTrustedPublicOrigin(
  request: Request,
  policy: TrustedPublicOriginPolicy,
): Request {
  if (!policy.trustHost) return request;

  const requestUrl = new URL(request.url);
  const forwardedHost = firstForwardedValue(request.headers.get(FORWARDED_HOST_HEADER));
  const forwardedPort = firstForwardedValue(request.headers.get(FORWARDED_PORT_HEADER));
  const forwardedProto = firstForwardedValue(request.headers.get(FORWARDED_PROTO_HEADER));
  let publicHost: string | undefined;

  if (forwardedHost) {
    const protocol = forwardedProto ?? requestUrl.protocol.slice(0, -1);
    if (protocol === 'http' || protocol === 'https') {
      try {
        const publicOrigin = new URL(`${protocol}://${forwardedHost}`);
        if (forwardedPort && isValidPort(forwardedPort)) {
          publicOrigin.port = forwardedPort;
        }

        if (
          publicOrigin.pathname === '/' &&
          !publicOrigin.search &&
          !publicOrigin.hash &&
          !publicOrigin.username &&
          !publicOrigin.password &&
          policy.allowedOrigins.includes(publicOrigin.origin)
        ) {
          requestUrl.protocol = publicOrigin.protocol;
          requestUrl.hostname = publicOrigin.hostname;
          requestUrl.port = publicOrigin.port;
          publicHost = publicOrigin.host;
        }
      } catch {
        // Ignore malformed forwarded origins and retain the server request origin.
      }
    }
  }

  return withoutForwardedOriginHeaders(requestUrl, request, publicHost);
}

function firstForwardedValue(value: string | null): string | null {
  const first = value?.split(',', 1)[0]?.trim();
  return first || null;
}

function isValidPort(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const port = Number(value);
  return port >= 1 && port <= 65_535;
}

function withoutForwardedOriginHeaders(
  url: URL,
  request: Request,
  publicHost: string | undefined,
): Request {
  // Passing the Request object itself as RequestInit relies on Web IDL brand
  // checks and fails for host-wrapped requests (Node 26 / Hono). Copy the
  // standard fields instead, preserving the method, headers, body and signal.
  const init: RequestInit = {
    method: request.method,
    headers: new Headers(request.headers),
    redirect: request.redirect,
    signal: request.signal,
  };
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
    init.body = request.body;
    (init as RequestInit & { duplex: 'half' }).duplex = 'half';
  }
  const sanitized = new Request(url, init);
  sanitized.headers.delete(FORWARDED_HOST_HEADER);
  sanitized.headers.delete(FORWARDED_PORT_HEADER);
  sanitized.headers.delete(FORWARDED_PROTO_HEADER);
  if (publicHost) sanitized.headers.set('host', publicHost);
  return sanitized;
}
