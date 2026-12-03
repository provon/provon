import { describe, expect, it } from 'vitest';
import { InMemoryAuthRateLimiter } from './in-memory-rate-limiter.js';

describe('InMemoryAuthRateLimiter', () => {
  it('normalizes identity keys and restores capacity after the window', async () => {
    let now = 1_000;
    const limiter = new InMemoryAuthRateLimiter({
      now: () => now,
      identityLimit: 2,
      clientLimit: 10,
      windowMs: 60_000,
    });
    const input = {
      action: 'credentials_sign_in' as const,
      request: new Request('https://provon.test', {
        headers: { 'x-forwarded-for': '203.0.113.1' },
      }),
    };

    await expect(limiter.allow({ ...input, identifier: ' User@Example.com ' })).resolves.toBe(true);
    await expect(limiter.allow({ ...input, identifier: 'user@example.com' })).resolves.toBe(true);
    await expect(limiter.allow({ ...input, identifier: 'USER@example.com' })).resolves.toBe(false);

    now += 60_000;
    await expect(limiter.allow({ ...input, identifier: 'user@example.com' })).resolves.toBe(true);
  });

  it('limits unique identities by client without penalizing another client', async () => {
    const limiter = new InMemoryAuthRateLimiter({
      identityLimit: 10,
      clientLimit: 2,
    });
    const request = (address: string) =>
      new Request('https://provon.test', {
        headers: { 'x-forwarded-for': address },
      });

    await expect(
      limiter.allow({
        action: 'password_register',
        identifier: 'one@example.com',
        request: request('203.0.113.1'),
      }),
    ).resolves.toBe(true);
    await expect(
      limiter.allow({
        action: 'password_register',
        identifier: 'two@example.com',
        request: request('203.0.113.1'),
      }),
    ).resolves.toBe(true);
    await expect(
      limiter.allow({
        action: 'password_register',
        identifier: 'three@example.com',
        request: request('203.0.113.1'),
      }),
    ).resolves.toBe(false);
    await expect(
      limiter.allow({
        action: 'password_register',
        identifier: 'three@example.com',
        request: request('203.0.113.2'),
      }),
    ).resolves.toBe(true);
  });
});
