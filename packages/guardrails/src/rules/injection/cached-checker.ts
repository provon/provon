import {
  BoundedVerdictCache,
  verdictCacheKey,
  type CachedGuardrailVerdict,
} from '../../verdict-cache.js';
import type {
  InjectionChecker,
  InjectionCheckerRequest,
  InjectionCheckerVerdict,
} from './targets.js';

export interface InjectionCheckOutcome extends InjectionCheckerVerdict {
  cached: boolean;
}

/** Same hash-key caching discipline for the injection LLM checker. */
export class CachingInjectionChecker implements InjectionChecker {
  constructor(
    private readonly inner: InjectionChecker,
    private readonly enabled: boolean,
    private readonly model: string,
    private readonly cache: BoundedVerdictCache<CachedGuardrailVerdict> = new BoundedVerdictCache({
      ttlMs: 300000,
      maxEntries: 1024,
    }),
    private readonly maxTokens: number = 256,
  ) {}
  async check(request: InjectionCheckerRequest): Promise<InjectionCheckOutcome> {
    if (!this.enabled) {
      const verdict = await this.inner.check(request);
      return { ...verdict, cached: false };
    }
    const key = await verdictCacheKey([
      'injection:v2',
      this.model,
      String(this.maxTokens),
      'input',
      request.scope,
      request.text,
    ]);
    const hit = this.cache.get(key);
    if (hit)
      return {
        verdict: hit.verdict,
        category: hit.category as InjectionCheckerVerdict['category'],
        cached: true,
      };
    const verdict = await this.inner.check(request);
    this.cache.set(key, { verdict: verdict.verdict, category: verdict.category });
    return { ...verdict, cached: false };
  }
}
