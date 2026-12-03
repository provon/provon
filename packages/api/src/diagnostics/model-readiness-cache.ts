import type {
  DiagnosticModelReadiness,
  DiagnosticModelReadinessResolver,
} from '@provon/api/diagnostics/model-readiness';
import { cacheKey, cachedValue, type CacheEntry } from '../gateway/runtime/ttl-map-cache.js';

export const DEFAULT_DIAGNOSTIC_MODEL_READINESS_CACHE_TTL_MS = 30_000;

export interface DiagnosticModelReadinessCacheOptions {
  ttlMs?: number;
  now?: () => number;
}

/**
 * Caches readiness answers per project, model and feature set.
 *
 * Resolving rebuilds the gateway capability matrix and the model selection
 * manifest, and reads provider keys, so an uncached resolver makes every
 * diagnostic run pay for the same answer on every scheduling pass. The TTL
 * is short because a readiness change should take effect promptly, and
 * concurrent callers share one in-flight load.
 */
export function cacheDiagnosticModelReadinessResolver(
  resolver: DiagnosticModelReadinessResolver,
  options: DiagnosticModelReadinessCacheOptions = {},
): DiagnosticModelReadinessResolver {
  const ttlMs = options.ttlMs ?? DEFAULT_DIAGNOSTIC_MODEL_READINESS_CACHE_TTL_MS;
  if (ttlMs <= 0) return resolver;
  const now = options.now ?? Date.now;
  const cache = new Map<string, CacheEntry<DiagnosticModelReadiness>>();

  return {
    resolve: (projectId, requirement) =>
      cachedValue({
        cache,
        key: cacheKey(
          projectId,
          requirement.model.trim().toLowerCase(),
          [...(requirement.features ?? [])].sort().join(','),
        ),
        nowMs: now(),
        ttlMs,
        load: () => resolver.resolve(projectId, requirement),
      }),
  };
}
