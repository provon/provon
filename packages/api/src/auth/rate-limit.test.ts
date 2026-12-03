import { describe, expect, it } from 'vitest';
import {
  AuthRateLimiterUnavailableError,
  enforceAuthRateLimit,
  type AuthRateLimiter,
} from './rate-limit.js';

const request = new Request('https://api.provon.test/v1/auth/sessions');

class StubLimiter implements AuthRateLimiter {
  constructor(private readonly allowed: boolean) {}

  async allow(): Promise<boolean> {
    return this.allowed;
  }
}

class UnavailableLimiter implements AuthRateLimiter {
  async allow(input: { action: 'password_register' }): Promise<boolean> {
    throw new AuthRateLimiterUnavailableError(input.action, new Error('binding down'));
  }
}

class ProgrammingBugLimiter implements AuthRateLimiter {
  async allow(): Promise<boolean> {
    throw new TypeError('unexpected programming bug');
  }
}

describe('enforceAuthRateLimit', () => {
  it('continues when no limiter is configured', async () => {
    await expect(
      enforceAuthRateLimit(undefined, 'credentials_sign_in', 'user@example.test', request),
    ).resolves.toBeNull();
  });

  it('continues when the limiter allows the attempt', async () => {
    await expect(
      enforceAuthRateLimit(
        new StubLimiter(true),
        'credentials_sign_in',
        'user@example.test',
        request,
      ),
    ).resolves.toBeNull();
  });

  it('returns the 429 RATE_LIMITED quota response when the limiter denies', async () => {
    const response = await enforceAuthRateLimit(
      new StubLimiter(false),
      'credentials_sign_in',
      'user@example.test',
      request,
    );

    expect(response).not.toBeNull();
    expect(response!.status).toBe(429);
    expect(response!.headers.get('retry-after')).toBe('60');
    const body = await response!.json();
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  it('projects a limiter binding failure as 503 RATE_LIMITER_UNAVAILABLE, distinct from 429', async () => {
    const response = await enforceAuthRateLimit(
      new UnavailableLimiter(),
      'password_register',
      'user@example.test',
      request,
    );

    expect(response).not.toBeNull();
    expect(response!.status).toBe(503);
    const body = await response!.json();
    expect(body.error.code).toBe('RATE_LIMITER_UNAVAILABLE');
    expect(body.error.details.action).toBe('password_register');
  });

  it('propagates unrelated errors instead of masking them as a rate-limit response', async () => {
    await expect(
      enforceAuthRateLimit(
        new ProgrammingBugLimiter(),
        'credentials_sign_in',
        'user@example.test',
        request,
      ),
    ).rejects.toBeInstanceOf(TypeError);
  });
});
