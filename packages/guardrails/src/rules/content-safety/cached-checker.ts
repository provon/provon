import {
  BoundedVerdictCache,
  verdictCacheKey,
  type CachedGuardrailVerdict,
} from '../../verdict-cache.js';
import type {
  ContentSafetyChecker,
  ContentSafetyCheckInput,
  ContentSafetyVerdict,
} from './types.js';

export interface ContentSafetyOutcome extends ContentSafetyVerdict {
  cached: boolean;
}

/** Same hash-key caching discipline for the content-safety checker. */
export class CachingContentSafetyChecker implements ContentSafetyChecker {
  constructor(
    private readonly inner: ContentSafetyChecker,
    private readonly enabled: boolean,
    private readonly model: string,
    private readonly cache: BoundedVerdictCache<CachedGuardrailVerdict> = new BoundedVerdictCache({
      ttlMs: 300000,
      maxEntries: 1024,
    }),
    private readonly maxTokens: number = 128,
    private readonly direction: 'input' | 'output' = 'input',
  ) {}
  async check(input: ContentSafetyCheckInput): Promise<ContentSafetyOutcome> {
    if (!this.enabled) {
      const verdict = await this.inner.check(input);
      return { ...verdict, cached: false };
    }
    const key = await verdictCacheKey([
      'content-safety:v1',
      this.model,
      String(this.maxTokens),
      this.direction,
      input.text,
    ]);
    const hit = this.cache.get(key);
    if (hit)
      return {
        verdict: hit.verdict,
        category: hit.category as ContentSafetyVerdict['category'],
        cached: true,
      };
    const verdict = await this.inner.check(input);
    this.cache.set(key, { verdict: verdict.verdict, category: verdict.category });
    return { ...verdict, cached: false };
  }
}
