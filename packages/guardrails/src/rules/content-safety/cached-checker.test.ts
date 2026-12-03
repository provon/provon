import { BoundedVerdictCache } from '../../verdict-cache.js';
import { describe, expect, it, vi } from 'vitest';
import { CachingContentSafetyChecker } from './cached-checker.js';

describe('injected verdict cache', () => {
  it('separates content-safety directions and output-token budgets', async () => {
    const backing = { check: vi.fn(async () => ({ verdict: 'allow' as const, category: null })) };
    const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
    const input = { text: 'sample' };
    expect(
      (await new CachingContentSafetyChecker(backing, true, 'm', store, 128, 'input').check(input))
        .cached,
    ).toBe(false);
    expect(
      (await new CachingContentSafetyChecker(backing, true, 'm', store, 128, 'input').check(input))
        .cached,
    ).toBe(true);
    expect(
      (await new CachingContentSafetyChecker(backing, true, 'm', store, 128, 'output').check(input))
        .cached,
    ).toBe(false);
    expect(
      (await new CachingContentSafetyChecker(backing, true, 'm', store, 256, 'input').check(input))
        .cached,
    ).toBe(false);
    expect(backing.check).toHaveBeenCalledTimes(3);
  });
});
