import type { ReviewOutput } from '../review/review-response.js';

/**
 * Port for caching a single review model call's output. Keys are derived from
 * the diagnosis input hash, model and review schema version, so a cache may be
 * safely reused across conversations. Implementations must return defensive
 * copies: callers mutate the assessments they receive and must not corrupt the
 * cached entry.
 */
export interface ReviewCache {
  get(cacheKey: string): ReviewOutput | null;
  set(cacheKey: string, result: ReviewOutput): void;
}

export const DEFAULT_REVIEW_CACHE_LIMIT = 256;

/** Bounded LRU review cache. */
export function createReviewCache(limit = DEFAULT_REVIEW_CACHE_LIMIT): ReviewCache {
  const entries = new Map<string, ReviewOutput>();
  return {
    get(cacheKey) {
      const cached = entries.get(cacheKey);
      if (!cached) return null;
      // Touch for LRU recency.
      entries.delete(cacheKey);
      entries.set(cacheKey, cached);
      return cloneReviewOutput(cached);
    },
    set(cacheKey, result) {
      entries.set(cacheKey, cloneReviewOutput(result));
      while (entries.size > limit) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
      }
    },
  };
}

/** Cache that stores nothing; the default when no cache is supplied. */
export const noopReviewCache: ReviewCache = {
  get: () => null,
  set: () => {},
};

function cloneReviewOutput(result: ReviewOutput): ReviewOutput {
  return {
    verdicts: result.verdicts.map((assessment) => ({
      ...assessment,
      supportingFactIds: [...assessment.supportingFactIds],
      contradictingFactIds: [...assessment.contradictingFactIds],
    })),
    discoveries: (result.discoveries ?? []).map((discovery) => ({
      ...discovery,
      supportingFactIds: [...discovery.supportingFactIds],
      contradictingFactIds: [...discovery.contradictingFactIds],
    })),
    reviewerRefs: [...result.reviewerRefs],
    error: result.error,
    metadata: { ...result.metadata },
  };
}
