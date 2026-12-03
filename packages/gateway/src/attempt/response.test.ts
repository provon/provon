import { describe, expect, it } from 'vitest';
import { headersForKnownBody } from '../http/headers.js';
import {
  attemptFailureSummary,
  gatewayFailureResponse,
  readResponseTextWithLimit,
} from './response.js';
import type { GatewayAttempt } from './types.js';

describe('response headers for a body the gateway rebuilds', () => {
  it('drops the framing headers that no longer describe that body', () => {
    const headers = headersForKnownBody(
      new Headers({
        'content-type': 'application/json',
        'content-length': '512',
        'content-encoding': 'gzip',
        'x-upstream-request-id': 'req_upstream_1',
      }),
    );

    // The gateway hands the caller decompressed bytes it re-serialized itself, so
    // forwarding either header would describe a body nobody will send.
    expect(headers.get('content-length')).toBeNull();
    expect(headers.get('content-encoding')).toBeNull();
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-upstream-request-id')).toBe('req_upstream_1');
  });
});

describe('gateway failure response', () => {
  it('re-emits the upstream error body without the upstream encoding headers', async () => {
    const upstream = new Response(JSON.stringify({ error: { code: 'upstream_bad' } }), {
      status: 500,
      headers: {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': '64',
      },
    });

    const response = await gatewayFailureResponse(upstream, []);

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('content-length')).toBeNull();
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'upstream_bad', attempts: [] },
    });
  });

  it('falls back to an HTTP-coded error when the upstream body is not JSON', async () => {
    const upstream = new Response('upstream exploded', { status: 502 });

    const response = await gatewayFailureResponse(upstream, []);

    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'UPSTREAM_HTTP_502', message: 'upstream exploded' },
    });
  });
});

describe('attempt failure summary', () => {
  it('names the provider and status when the caller has no error type', () => {
    expect(
      attemptFailureSummary({ attempt: attempt(2), status: 503, errorType: null }),
    ).toMatchObject({
      index: 2,
      source: 'gpt-4o/openai/byok/2',
      provider: 'openai',
      upstreamProvider: 'openai',
      model: 'gpt-4o',
      status: 503,
      errorType: 'openai.http_503',
    });
  });
});

describe('bounded response body reading', () => {
  it('stops at the byte budget and reports truncation', async () => {
    await expect(readResponseTextWithLimit(new Response('abcdefghij'), 4)).resolves.toEqual({
      bodyText: 'abcd',
      truncated: true,
    });
  });

  it('returns the whole body when it fits the budget', async () => {
    await expect(readResponseTextWithLimit(new Response('abc'), 1_024)).resolves.toEqual({
      bodyText: 'abc',
      truncated: false,
    });
  });

  it('reports an empty body rather than inventing one', async () => {
    await expect(readResponseTextWithLimit(new Response(null), 1_024)).resolves.toEqual({
      bodyText: '',
      truncated: false,
    });
  });
});

function attempt(index: number): GatewayAttempt {
  return {
    index,
    source: `gpt-4o/openai/byok/${index}`,
    authType: 'byok',
    provider: 'openai',
    upstream: { provider: 'openai', apiKey: 'sk-test', authType: 'byok' },
    requestedModel: 'gpt-4o',
    gatewayModel: 'gpt-4o',
    upstreamModel: 'gpt-4o',
    path: '/chat/completions',
    priority: index,
    circuitKey: `byok:openai:test:${index}`,
  };
}
