import { BoundedVerdictCache } from '../../verdict-cache.js';
import { describe, expect, it, vi } from 'vitest';
import type { SemanticCheckInput, SemanticVerdict } from './types.js';
import { CachingSemanticChecker } from './cached-checker.js';

describe('CachingSemanticChecker', () => {
  it.each(['policyText', 'categories', 'maxCheckerOutputTokens', 'model', 'context'] as const)(
    'invalidates a shared verdict when %s changes',
    async (field) => {
      const backing = {
        check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'block', category: 'pii' })),
      };
      const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
      const base: SemanticCheckInput = {
        policy: {
          policyId: 'policy',
          policyText: 'first policy',
          categories: ['pii'],
          maxCheckerOutputTokens: 64,
          model: 'checker',
        } as SemanticCheckInput['policy'],
        segment: 'sample',
        context: 'first context',
      };
      const changed =
        field === 'context'
          ? { ...base, context: 'second context' }
          : {
              ...base,
              policy: {
                ...base.policy,
                [field]:
                  field === 'categories'
                    ? ['secret']
                    : field === 'maxCheckerOutputTokens'
                      ? 128
                      : 'changed',
              },
            };
      await new CachingSemanticChecker(backing, true, 'input', store).check(base);
      const next = await new CachingSemanticChecker(backing, true, 'input', store).check(changed);
      expect(next.cached).toBe(false);
      expect(backing.check).toHaveBeenCalledTimes(2);
    },
  );
  it('isolates input and output verdicts in the same backing cache', async () => {
    const backing = {
      check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'allow', category: null })),
    };
    const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
    const request = input('direction-specific sample');
    await new CachingSemanticChecker(backing, true, 'input', store).check(request);
    const output = await new CachingSemanticChecker(backing, true, 'output', store).check(request);
    expect(output.cached).toBe(false);
    expect(backing.check).toHaveBeenCalledTimes(2);
  });
  it('category allowlist reordering does not invalidate an equivalent review', async () => {
    const backing = {
      check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'allow', category: null })),
    };
    const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
    const request = {
      ...input('same allowlist'),
      policy: { ...policy, categories: ['pii', 'secret'] },
    };
    await new CachingSemanticChecker(backing, true, 'input', store).check(request);
    const next = await new CachingSemanticChecker(backing, true, 'input', store).check({
      ...request,
      policy: { ...request.policy, categories: ['secret', 'pii'] },
    });
    expect(next.cached).toBe(true);
    expect(backing.check).toHaveBeenCalledOnce();
  });
  it('does not cache an exception and retries the real checker', async () => {
    const backing = {
      check: vi
        .fn<() => Promise<SemanticVerdict>>()
        .mockRejectedValueOnce(new Error('unavailable'))
        .mockResolvedValue({ verdict: 'allow', category: null }),
    };
    const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
    const checker = new CachingSemanticChecker(backing, true, 'input', store);
    await expect(checker.check(input('retry'))).rejects.toThrow('unavailable');
    expect(store.size).toBe(0);
    expect((await checker.check(input('retry'))).cached).toBe(false);
    expect((await checker.check(input('retry'))).cached).toBe(true);
    expect(backing.check).toHaveBeenCalledTimes(2);
  });
  it('expired verdicts are reevaluated instead of replayed', async () => {
    let now = 0;
    const backing = {
      check: vi
        .fn<() => Promise<SemanticVerdict>>()
        .mockResolvedValueOnce({ verdict: 'allow', category: null })
        .mockResolvedValue({ verdict: 'block', category: 'pii' }),
    };
    const store = new BoundedVerdictCache({ ttlMs: 10, maxEntries: 1024, now: () => now });
    const checker = new CachingSemanticChecker(backing, true, 'input', store);
    await checker.check(input('expiry'));
    now = 10;
    expect(await checker.check(input('expiry'))).toMatchObject({
      verdict: 'block',
      category: 'pii',
      cached: false,
    });
    expect(backing.check).toHaveBeenCalledTimes(2);
  });
  const policy = {
    policyId: 'p1',
    model: 'classifier',
    categories: ['pii'],
  } as SemanticCheckInput['policy'];
  function input(segment: string): SemanticCheckInput {
    return { policy, context: 'ctx', segment, signal: undefined };
  }
  it('serves the second identical review from cache', async () => {
    const inner = {
      check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'block', category: 'pii' })),
    };
    const checker = new CachingSemanticChecker(inner, true);
    const first = await checker.check(input('secret-a'));
    const second = await checker.check(input('secret-a'));
    expect(first.cached).toBe(false);
    expect(second).toMatchObject({ verdict: 'block', category: 'pii', cached: true });
    expect(inner.check).toHaveBeenCalledOnce();
  });
  it('does not share verdicts across segments or policies', async () => {
    const inner = {
      check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'allow', category: null })),
    };
    const checker = new CachingSemanticChecker(inner, true);
    await checker.check(input('a'));
    await checker.check(input('b'));
    const otherPolicy = { ...policy, policyId: 'p2' } as typeof policy;
    await checker.check({ ...input('a'), policy: otherPolicy });
    expect(inner.check).toHaveBeenCalledTimes(3);
  });
  it('bypasses the cache when disabled', async () => {
    const inner = {
      check: vi.fn(async (): Promise<SemanticVerdict> => ({ verdict: 'allow', category: null })),
    };
    const checker = new CachingSemanticChecker(inner, false);
    await checker.check(input('a'));
    const second = await checker.check(input('a'));
    expect(second.cached).toBe(false);
    expect(inner.check).toHaveBeenCalledTimes(2);
  });
});
