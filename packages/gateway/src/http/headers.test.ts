import { describe, expect, it } from 'vitest';
import {
  gatewayClientResponseHeaders,
  headersForForwardedBody,
  headersForKnownBody,
  headersForTranslatedBody,
} from './headers.js';

describe('gateway client response headers', () => {
  it('keeps client-facing headers and drops provider transport headers', () => {
    const headers = gatewayClientResponseHeaders(
      new Headers({
        'content-type': 'application/json',
        'cache-control': 'no-cache',
        'retry-after': '3',
        'x-request-id': 'req_1',
        'x-ratelimit-remaining-requests': '9',
        'anthropic-ratelimit-requests-remaining': '8',
        'eo-cache-status': 'MISS',
        'eo-log-uuid': 'uuid',
        'x-ds-trace-id': 'trace',
        server: 'openresty',
        'x-powered-by': 'express',
        'set-cookie': 'session=upstream',
        'strict-transport-security': 'max-age=31536000',
        'access-control-allow-origin': '*',
        'access-control-allow-credentials': 'true',
        connection: 'keep-alive',
        'transfer-encoding': 'chunked',
        vary: 'accept-encoding',
      }),
    );

    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('cache-control')).toBe('no-cache');
    expect(headers.get('retry-after')).toBe('3');
    expect(headers.get('x-request-id')).toBe('req_1');
    expect(headers.get('x-ratelimit-remaining-requests')).toBe('9');
    expect(headers.get('anthropic-ratelimit-requests-remaining')).toBe('8');
    expect(headers.has('eo-cache-status')).toBe(false);
    expect(headers.has('eo-log-uuid')).toBe(false);
    expect(headers.has('x-ds-trace-id')).toBe(false);
    expect(headers.has('server')).toBe(false);
    expect(headers.has('x-powered-by')).toBe(false);
    expect(headers.has('set-cookie')).toBe(false);
    expect(headers.has('strict-transport-security')).toBe(false);
    expect(headers.has('access-control-allow-origin')).toBe(false);
    expect(headers.has('access-control-allow-credentials')).toBe(false);
    expect(headers.has('connection')).toBe(false);
    expect(headers.has('transfer-encoding')).toBe(false);
    expect(headers.has('vary')).toBe(false);
  });
});

describe('translated response headers', () => {
  it('declares JSON for a rebuilt JSON body and drops the stale length', () => {
    const headers = headersForTranslatedBody(
      new Headers({
        'content-type': 'text/plain',
        'content-length': '42',
        'x-request-id': 'req_1',
      }),
    );

    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.has('content-length')).toBe(false);
    expect(headers.get('x-request-id')).toBe('req_1');
  });

  it('drops stale framing headers, including the upstream content-encoding', () => {
    const headers = headersForTranslatedBody(
      new Headers({
        'content-type': 'text/plain',
        'content-length': '42',
        'content-encoding': 'gzip',
        'x-request-id': 'req_1',
      }),
    );

    // fetch decompresses the body, so the encoding and length describe bytes the
    // gateway no longer sends.
    expect(headers.get('content-encoding')).toBeNull();
    expect(headers.get('content-length')).toBeNull();
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-request-id')).toBe('req_1');
  });

  it('leaves content-type alone for a body whose media type is already known', () => {
    const headers = headersForKnownBody(
      new Headers({
        'content-type': 'application/problem+json',
        'content-length': '12',
        'content-encoding': 'br',
      }),
    );

    expect(headers.get('content-type')).toBe('application/problem+json');
    expect(headers.get('content-length')).toBeNull();
    expect(headers.get('content-encoding')).toBeNull();
  });

  it('keeps an event stream declared as SSE', () => {
    const headers = headersForTranslatedBody(
      new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
    );

    expect(headers.get('content-type')).toBe('text/event-stream');
  });

  it('does not mutate the upstream headers it copies', () => {
    const upstream = new Headers({ 'content-type': 'text/plain', 'content-length': '7' });
    headersForTranslatedBody(upstream);

    expect(upstream.get('content-type')).toBe('text/plain');
    expect(upstream.get('content-length')).toBe('7');
  });
});

describe('forwarded upstream headers', () => {
  it('drops an encoding fetch already decoded', () => {
    const headers = headersForForwardedBody(
      new Headers({ 'content-encoding': 'gzip', 'content-length': '999', 'x-id': 'req_1' }),
    );

    expect(headers?.get('content-encoding')).toBeNull();
    expect(headers?.get('content-length')).toBeNull();
    expect(headers?.get('x-id')).toBe('req_1');
  });

  it('treats a stack of decodable encodings the same way', () => {
    const headers = headersForForwardedBody(
      new Headers({ 'content-encoding': 'gzip, br', 'content-length': '12' }),
    );

    expect(headers?.get('content-encoding')).toBeNull();
  });

  it('leaves an encoding fetch does not decode alone', () => {
    expect(headersForForwardedBody(new Headers({ 'content-encoding': 'zstd' }))).toBeNull();
    expect(headersForForwardedBody(new Headers({ 'content-encoding': 'gzip, zstd' }))).toBeNull();
  });

  it('reports no change when there is no encoding', () => {
    expect(headersForForwardedBody(new Headers({ 'content-type': 'application/json' }))).toBeNull();
  });
});
