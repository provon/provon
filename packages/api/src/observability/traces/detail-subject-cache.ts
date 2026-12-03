import type { TraceDetailSubject } from '@provon/observability/conversation/detail-subject';

interface CachedDetailSubject {
  expiresAt: number;
  promise: Promise<TraceDetailSubject>;
}

export interface TraceDetailSubjectCacheOptions {
  /** Positive TTL enables the cache; zero disables it entirely. */
  readonly ttlMs: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 20;

/**
 * Per-isolate cache for the fused detail subject.
 *
 * Telemetry is append-only and the subject is project-scoped, so a short TTL
 * is safe and removes the four warehouse round trips from repeat opens. The
 * cache stores the in-flight promise, which also coalesces concurrent opens of
 * the same trace into one load.
 */
export class TraceDetailSubjectCache {
  private readonly entries = new Map<string, CachedDetailSubject>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: TraceDetailSubjectCacheOptions) {
    this.ttlMs = Math.max(0, Math.floor(opts.ttlMs));
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? DEFAULT_MAX_ENTRIES));
    this.now = opts.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.ttlMs > 0;
  }

  getOrLoad(key: string, load: () => Promise<TraceDetailSubject>): Promise<TraceDetailSubject> {
    if (!this.enabled) return load();
    const now = this.now();
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > now) return existing.promise;
    if (existing) this.entries.delete(key);

    const entry: CachedDetailSubject = {
      expiresAt: now + this.ttlMs,
      promise: load(),
    };
    this.entries.set(key, entry);
    void entry.promise.then(
      () => {
        if (this.entries.get(key) === entry) entry.expiresAt = this.now() + this.ttlMs;
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    this.evict(now);
    return entry.promise;
  }

  clear(): void {
    this.entries.clear();
  }

  private evict(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
