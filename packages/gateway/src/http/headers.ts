import { isEventStream } from './streams.js';

/**
 * Headers for a body the gateway rebuilt. `fetch` hands back a decompressed
 * body, so `content-encoding` and `content-length` describe bytes that no
 * longer exist; forwarding them makes clients fail to decode the response.
 */
export function headersForKnownBody(headers: Headers): Headers {
  const next = new Headers(headers);
  next.delete('content-length');
  next.delete('content-encoding');
  return next;
}

export function headersForTranslatedBody(headers: Headers): Headers {
  const next = headersForKnownBody(headers);
  next.set('content-type', isEventStream(headers) ? 'text/event-stream' : 'application/json');
  return next;
}

/** Encodings `fetch` decodes before handing the body to us. */
const ENCODINGS_FETCH_DECODES = new Set(['gzip', 'x-gzip', 'deflate', 'br']);

/**
 * Headers for an upstream body forwarded as-is.
 *
 * `fetch` decodes the encodings above, so keeping `content-encoding` (and the
 * compressed `content-length`) would describe bytes the caller never receives.
 * An encoding `fetch` does not decode is left untouched: there the body really
 * is still encoded and the header is accurate. Returns `null` when the headers
 * already describe the forwarded body and nothing needs to change.
 */
export function headersForForwardedBody(headers: Headers): Headers | null {
  const encoding = headers.get('content-encoding');
  if (!encoding) return null;
  const encodings = encoding
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (encodings.length === 0 || encodings.some((token) => !ENCODINGS_FETCH_DECODES.has(token))) {
    return null;
  }
  const next = new Headers(headers);
  next.delete('content-encoding');
  next.delete('content-length');
  return next;
}
