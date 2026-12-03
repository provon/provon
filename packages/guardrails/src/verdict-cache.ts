/**
 * Bounded LRU + TTL cache for guardrail LLM verdicts.
 *
 * The cache stores verdicts only — callers key entries with a content hash,
 * so inspected prompts, policy text and raw messages never enter the cache.
 * It is intentionally in-isolate memory: no persistence, no cross-region
 * sharing, and a hard entry cap so a traffic spike cannot grow it without
 * bound. Eviction is LRU; reads refresh recency, TTL expiry is lazy.
 */

import { hashText } from './json.js';

export interface CachedGuardrailVerdict {
  verdict: 'allow' | 'block';
  category: string | null;
}

export interface VerdictCacheOptions {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

export class BoundedVerdictCache<V> {
  private readonly entries = new Map<string, CacheEntry<V>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;

  constructor(options: VerdictCacheOptions) {
    if (options.maxEntries <= 0) throw new Error('verdict cache maxEntries must be positive');
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
    this.now = options.now ?? (() => Date.now());
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Refresh LRU recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: V): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get stats(): { hits: number; misses: number; size: number } {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

/**
 * Build a hash-only cache key from logical parts. Parts are length-prefixed
 * to prevent cross-scope collisions and hashed together so no inspected text
 * is retained as the map key.
 */
export async function verdictCacheKey(
  parts: readonly (string | null | undefined)[],
): Promise<string> {
  const framed = parts
    .map((part) => {
      const value = part ?? '';
      return `${value.length}:${value}`;
    })
    .join('|');
  return hashText(framed);
}
