/**
 * Redirect hop normalization for one upstream attempt.
 *
 * The executor follows redirects with `redirect: 'manual'` and revalidates
 * every hop against the outbound URL policy before dispatching. These pure
 * helpers decide whether a hop changes the request method and which hop
 * credentials must be stripped when the redirect crosses an origin.
 */

export const MAX_GATEWAY_REDIRECTS = 5;

const GATEWAY_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function isGatewayRedirectStatus(status: number): boolean {
  return GATEWAY_REDIRECT_STATUSES.has(status);
}

/**
 * RFC 9110: 303 switches POST (and any non-HEAD method) to GET; 301/302 switch
 * only POST to GET; 307/308 preserve the method and body.
 */
export function redirectChangesMethodToGet(status: number, method: string): boolean {
  return status === 303
    ? method !== 'HEAD'
    : (status === 301 || status === 302) && method === 'POST';
}

/**
 * Cross-origin redirects must not replay the previous origin's credentials.
 * Returns a copied header set so the in-flight hop headers stay immutable.
 */
export function headersWithoutCrossOriginCredentials(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of ['authorization', 'proxy-authorization', 'cookie', 'x-api-key']) {
    headers.delete(name);
  }
  return headers;
}
