import { describe, expect, it } from 'vitest';
import { retryDecisionForNetworkError, retryDecisionForStatus } from './retry-policy.js';

describe('Gateway retry policy', () => {
  it('does not retry by default', () => {
    expect(
      retryDecisionForStatus({
        policy: undefined,
        status: 429,
        headers: new Headers(),
        attemptNumber: 0,
      }),
    ).toEqual({ retry: false, delayMs: 0, reason: null });
  });

  it('retries configured statuses and follows retry-after-ms', () => {
    expect(
      retryDecisionForStatus({
        policy: { enabled: true, maxRetries: 2, followRetryAfter: true },
        status: 429,
        headers: new Headers({ 'retry-after-ms': '1250' }),
        attemptNumber: 0,
      }),
    ).toEqual({ retry: true, delayMs: 1250, reason: 'status' });
  });

  it('falls back to exponential delay when retry-after exceeds the policy cap', () => {
    expect(
      retryDecisionForStatus({
        policy: {
          enabled: true,
          maxRetries: 2,
          maxRetryAfterMs: 100,
          baseDelayMs: 50,
          maxDelayMs: 500,
        },
        status: 503,
        headers: new Headers({ 'retry-after-ms': '1000' }),
        attemptNumber: 1,
      }),
    ).toEqual({ retry: true, delayMs: 100, reason: 'status' });
  });

  it('measures an HTTP-date retry-after against the attempt clock', () => {
    const nowMs = Date.parse('2026-01-01T00:00:00Z');
    const decision = retryDecisionForStatus({
      policy: { enabled: true, maxRetries: 2, followRetryAfter: true },
      status: 429,
      headers: new Headers({ 'retry-after': 'Thu, 01 Jan 2026 00:00:03 GMT' }),
      attemptNumber: 0,
      nowMs,
    });

    expect(decision).toEqual({ retry: true, delayMs: 3_000, reason: 'status' });
  });

  it('only retries network errors when enabled', () => {
    expect(
      retryDecisionForNetworkError({
        policy: { enabled: true, maxRetries: 1, networkErrors: true },
        attemptNumber: 0,
      }),
    ).toEqual({ retry: true, delayMs: 250, reason: 'network_error' });
  });
});
