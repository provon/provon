import { BoundedVerdictCache, type CachedGuardrailVerdict } from '@provon/guardrails/verdict-cache';
const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_ENTRIES = 1_024;

const caches = new Map<string, BoundedVerdictCache<CachedGuardrailVerdict>>();

/** Process/isolate-wide cache shared by semantic policies and injection checkers. */
export function guardrailVerdictCache(scope = ''): BoundedVerdictCache<CachedGuardrailVerdict> {
  let cache = caches.get(scope);
  if (!cache) {
    if (caches.size >= 64) caches.clear();
    cache = new BoundedVerdictCache({ ttlMs: DEFAULT_TTL_MS, maxEntries: DEFAULT_MAX_ENTRIES });
    caches.set(scope, cache);
  }
  return cache;
}
