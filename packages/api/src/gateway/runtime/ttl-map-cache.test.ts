import { describe, expect, it, vi } from 'vitest';
import { cachedValue, type CacheEntry } from './ttl-map-cache.js';

describe('cachedValue', () => {
  it('coalesces concurrent cold misses for the same key', async () => {
    const cache = new Map<string, CacheEntry<string>>();
    const load = vi.fn(async () => 'loaded');

    const [left, right] = await Promise.all([
      cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 30_000, load }),
      cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 30_000, load }),
    ]);

    expect(left).toBe('loaded');
    expect(right).toBe('loaded');
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.get('same')).toEqual({ value: 'loaded', expiresAt: 31_000 });
  });

  it('coalesces concurrent reloads after ttl expiry', async () => {
    const cache = new Map<string, CacheEntry<string>>([
      ['same', { value: 'expired', expiresAt: 1_000 }],
    ]);
    const load = vi.fn(async () => 'fresh');

    const [left, right] = await Promise.all([
      cachedValue({ cache, key: 'same', nowMs: 2_000, ttlMs: 30_000, load }),
      cachedValue({ cache, key: 'same', nowMs: 2_000, ttlMs: 30_000, load }),
    ]);

    expect(left).toBe('fresh');
    expect(right).toBe('fresh');
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.get('same')).toEqual({ value: 'fresh', expiresAt: 32_000 });
  });

  it('does not coalesce when ttl is disabled', async () => {
    const cache = new Map<string, CacheEntry<string>>();
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('left')
      .mockResolvedValueOnce('right');

    const [left, right] = await Promise.all([
      cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 0, load }),
      cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 0, load }),
    ]);

    expect(left).toBe('left');
    expect(right).toBe('right');
    expect(load).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
  });

  it('clears pending loads after rejection and retries on the next call', async () => {
    const cache = new Map<string, CacheEntry<string>>();
    const error = new Error('load failed');
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce('recovered');

    await expect(
      Promise.all([
        cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 30_000, load }),
        cachedValue({ cache, key: 'same', nowMs: 1_000, ttlMs: 30_000, load }),
      ]),
    ).rejects.toThrow(error);

    await expect(
      cachedValue({ cache, key: 'same', nowMs: 2_000, ttlMs: 30_000, load }),
    ).resolves.toBe('recovered');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not coalesce different keys', async () => {
    const cache = new Map<string, CacheEntry<string>>();
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('left')
      .mockResolvedValueOnce('right');

    const [left, right] = await Promise.all([
      cachedValue({ cache, key: 'left', nowMs: 1_000, ttlMs: 30_000, load }),
      cachedValue({ cache, key: 'right', nowMs: 1_000, ttlMs: 30_000, load }),
    ]);

    expect(left).toBe('left');
    expect(right).toBe('right');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
