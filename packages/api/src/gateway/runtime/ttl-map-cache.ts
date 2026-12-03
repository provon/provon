export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const pendingLoadsByCache = new WeakMap<
  Map<string, CacheEntry<unknown>>,
  Map<string, Promise<unknown>>
>();

export async function cachedValue<T>(input: {
  cache: Map<string, CacheEntry<T>>;
  key: string;
  nowMs: number;
  ttlMs: number;
  load: () => Promise<T>;
}): Promise<T> {
  const ttlMs = Math.max(0, input.ttlMs);
  const cached = input.cache.get(input.key);
  if (ttlMs > 0 && cached && cached.expiresAt > input.nowMs) return cached.value;
  if (ttlMs <= 0) return input.load();

  const pendingLoads = pendingLoadsForCache(input.cache);
  const pending = pendingLoads.get(input.key);
  if (pending) return pending as Promise<T>;

  const loaded = input.load().then((value) => {
    input.cache.set(input.key, { value, expiresAt: input.nowMs + ttlMs });
    return value;
  });
  pendingLoads.set(input.key, loaded);
  try {
    return await loaded;
  } finally {
    if (pendingLoads.get(input.key) === loaded) pendingLoads.delete(input.key);
  }
}

export function cacheKey(...parts: string[]): string {
  return parts.join('\0');
}

function pendingLoadsForCache<T>(cache: Map<string, CacheEntry<T>>): Map<string, Promise<unknown>> {
  const normalized = cache as Map<string, CacheEntry<unknown>>;
  let pendingLoads = pendingLoadsByCache.get(normalized);
  if (!pendingLoads) {
    pendingLoads = new Map();
    pendingLoadsByCache.set(normalized, pendingLoads);
  }
  return pendingLoads;
}
