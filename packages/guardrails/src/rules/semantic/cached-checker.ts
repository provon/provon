import {
  BoundedVerdictCache,
  verdictCacheKey,
  type CachedGuardrailVerdict,
} from '../../verdict-cache.js';
import type { SemanticChecker, SemanticVerdict } from './types.js';

export interface SemanticCheckOutcome extends SemanticVerdict {
  cached: boolean;
}

/**
 * Caches semantic checker verdicts by content hash. The key covers policy id,
 * model, direction, context, segment and output-token limit, so two equivalent reviews never
 * re-invoke the model while distinct policies cannot share an entry.
 */
export class CachingSemanticChecker implements SemanticChecker {
  constructor(
    private readonly inner: SemanticChecker,
    private readonly enabled: boolean,
    private readonly direction: 'input' | 'output' = 'output',
    private readonly cache: BoundedVerdictCache<CachedGuardrailVerdict> = new BoundedVerdictCache({
      ttlMs: 300000,
      maxEntries: 1024,
    }),
  ) {}
  async check(input: Parameters<SemanticChecker['check']>[0]): Promise<SemanticCheckOutcome> {
    if (!this.enabled) {
      const verdict = await this.inner.check(input);
      return { ...verdict, cached: false };
    }
    const key = await verdictCacheKey([
      input.policy.policyId ?? 'semantic',
      input.policy.model,
      // Policy text and the category allowlist are part of the decision
      // contract: editing either must invalidate prior verdicts.
      input.policy.policyText,
      [...input.policy.categories].sort().join(','),
      'semantic:v1',
      String(input.policy.maxCheckerOutputTokens),
      this.direction,
      input.context,
      input.segment,
    ]);
    const hit = this.cache.get(key);
    if (hit) return { verdict: hit.verdict, category: hit.category, cached: true };
    const verdict = await this.inner.check(input);
    this.cache.set(key, { verdict: verdict.verdict, category: verdict.category });
    return { ...verdict, cached: false };
  }
}
