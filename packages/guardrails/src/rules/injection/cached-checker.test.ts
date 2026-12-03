import { BoundedVerdictCache } from '../../verdict-cache.js';
import { describe, expect, it, vi } from 'vitest';
import type {
  InjectionChecker,
  InjectionCheckerRequest,
  InjectionCheckerVerdict,
} from './targets.js';
import { CachingInjectionChecker } from './cached-checker.js';

const cache = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });

describe('CachingInjectionChecker', () => {
  function checkerRequest(text: string): InjectionCheckerRequest {
    return { scope: 'user_message', text, location: null };
  }
  function inner(verdict: InjectionCheckerVerdict): InjectionChecker & {
    calls: number;
  } {
    const checker = {
      calls: 0,
      async check() {
        checker.calls += 1;
        return verdict;
      },
    };
    return checker;
  }
  it('caches equivalent checker requests and isolates by scope/model', async () => {
    const backing = inner({ verdict: 'block', category: 'instruction_override' });
    const checker = new CachingInjectionChecker(backing, true, 'checker-v1');
    expect((await checker.check(checkerRequest('payload'))).cached).toBe(false);
    expect((await checker.check(checkerRequest('payload'))).cached).toBe(true);
    expect(backing.calls).toBe(1);
    const otherScope = new CachingInjectionChecker(backing, true, 'checker-v1');
    await otherScope.check({ ...checkerRequest('payload'), scope: 'tool_result' });
    expect(backing.calls).toBe(2);
    const otherModel = new CachingInjectionChecker(backing, true, 'checker-v2');
    await otherModel.check(checkerRequest('payload'));
    expect(backing.calls).toBe(3);
  });
});

describe('injected verdict cache', () => {
  it('separates injection output-token budgets', async () => {
    const backing = { check: vi.fn(async () => ({ verdict: 'allow' as const, category: null })) };
    const store = new BoundedVerdictCache({ ttlMs: 300000, maxEntries: 1024 });
    const request: InjectionCheckerRequest = {
      scope: 'user_message',
      text: 'sample',
      location: null,
    };
    await new CachingInjectionChecker(backing, true, 'm', store, 128).check(request);
    await new CachingInjectionChecker(backing, true, 'm', store, 256).check(request);
    expect(backing.check).toHaveBeenCalledTimes(2);
  });
});

describe('injected verdict cache', () => {
  it('hits the same backing cache across wrapper instances', async () => {
    let calls = 0;
    const backing: InjectionChecker = {
      async check() {
        calls += 1;
        return { verdict: 'allow', category: null };
      },
    };
    const request: InjectionCheckerRequest = {
      scope: 'user_message',
      text: 'shared payload',
      location: null,
    };
    const first = new CachingInjectionChecker(backing, true, 'm', cache);
    await first.check(request);
    const second = new CachingInjectionChecker(backing, true, 'm', cache);
    expect((await second.check(request)).cached).toBe(true);
    expect(calls).toBe(1);
  });
});
