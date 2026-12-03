import { describe, expect, it } from 'vitest';
import { AuthRateLimiterUnavailableError } from '@provon/api/auth/rate-limit';
import { CloudflareAuthRateLimiter } from './rate-limiter.js';

describe('CloudflareAuthRateLimiter', () => {
  it('uses hashed normalized identities and a separate client budget', async () => {
    const identity = new FakeRateLimit();
    const client = new FakeRateLimit();
    const limiter = new CloudflareAuthRateLimiter({ identity, client });

    await expect(
      limiter.allow({
        action: 'credentials_sign_in',
        identifier: ' User@Example.com ',
        request: new Request('https://api.provon.test/v1/auth/sessions', {
          headers: { 'cf-connecting-ip': '203.0.113.1' },
        }),
      }),
    ).resolves.toBe(true);

    expect(identity.keys).toHaveLength(1);
    expect(identity.keys[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(identity.keys[0]).not.toContain('user@example.com');
    expect(client.keys).toEqual(['credentials_sign_in:203.0.113.1']);
  });

  it('rejects when either budget is exhausted', async () => {
    const identity = new FakeRateLimit(false);
    const client = new FakeRateLimit(true);
    const limiter = new CloudflareAuthRateLimiter({ identity, client });

    await expect(
      limiter.allow({
        action: 'password_register',
        identifier: 'user@example.com',
        request: new Request('https://api.provon.test/v1/auth/registrations'),
      }),
    ).resolves.toBe(false);
  });

  it('raises AuthRateLimiterUnavailableError instead of failing open when a binding throws', async () => {
    const limiter = new CloudflareAuthRateLimiter({
      identity: new ThrowingRateLimit(),
      client: new FakeRateLimit(),
    });

    const error = await limiter
      .allow({
        action: 'password_reset_request',
        identifier: 'user@example.com',
        request: new Request('https://api.provon.test'),
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AuthRateLimiterUnavailableError);
    expect((error as AuthRateLimiterUnavailableError).action).toBe('password_reset_request');
    expect((error as AuthRateLimiterUnavailableError).cause).toBeInstanceOf(Error);
  });
});

class FakeRateLimit implements RateLimit {
  readonly keys: string[] = [];

  constructor(private readonly success = true) {}

  async limit(options: RateLimitOptions): Promise<RateLimitOutcome> {
    this.keys.push(options.key);
    return { success: this.success };
  }
}

class ThrowingRateLimit implements RateLimit {
  async limit(): Promise<RateLimitOutcome> {
    throw new Error('rate limit binding unavailable');
  }
}
