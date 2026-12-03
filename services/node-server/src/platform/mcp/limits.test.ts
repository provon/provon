import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter, FixedWindowRateLimiter } from './limits.js';

describe('ConcurrencyLimiter', () => {
  it('caps in-flight work at the configured maximum', async () => {
    const limiter = new ConcurrencyLimiter(2);
    let inFlight = 0;
    let peak = 0;
    const runners: Array<Promise<void>> = [];
    for (let i = 0; i < 5; i += 1) {
      runners.push(
        (async () => {
          const release = await limiter.acquire();
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight -= 1;
          release();
        })(),
      );
    }
    await Promise.all(runners);
    expect(peak).toBe(2);
  });

  it('rejects a non-positive limit', () => {
    expect(() => new ConcurrencyLimiter(0)).toThrow();
  });

  it('fails a queued waiter once the queue timeout elapses', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const releaseFirst = await limiter.acquire();
    await expect(limiter.acquire(10)).rejects.toThrow(/connection slot/);
    // The rejected waiter does not consume a later release.
    releaseFirst();
    const releaseNext = await limiter.acquire();
    expect(typeof releaseNext).toBe('function');
    releaseNext();
  });
});

describe('FixedWindowRateLimiter', () => {
  it('allows up to the limit within a window then denies with retryAfter', () => {
    const limiter = new FixedWindowRateLimiter(60_000, 3);
    const t = 1_000;
    expect(limiter.check('srv:tool', t).allowed).toBe(true);
    expect(limiter.check('srv:tool', t).allowed).toBe(true);
    expect(limiter.check('srv:tool', t).allowed).toBe(true);
    const denied = limiter.check('srv:tool', t);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
  });

  it('refills after the window elapses and isolates keys', () => {
    const limiter = new FixedWindowRateLimiter(60_000, 1);
    expect(limiter.check('a', 0).allowed).toBe(true);
    expect(limiter.check('a', 0).allowed).toBe(false);
    // different key is independent
    expect(limiter.check('b', 0).allowed).toBe(true);
    // next window for 'a'
    expect(limiter.check('a', 60_000).allowed).toBe(true);
  });
});
