import type {
  GatewayProjectRuntimeResolver,
  GatewayProjectRuntimeSnapshot,
} from '@provon/gateway/routing/types';
import type {
  ModelPriceListInput,
  ModelPricingStore,
  OrganizationModelPriceRecord,
} from '@provon/model-pricing/types';

export const DEFAULT_GATEWAY_RUNTIME_CACHE_TTL_MS = 30_000;

const GATEWAY_RUNTIME_CACHE_VERSION = 'v2';
const DEFAULT_GATEWAY_RUNTIME_CACHE_PREFIX = 'gateway';
const MAX_GATEWAY_RUNTIME_L1_CACHE_ENTRIES = 1024;

export interface GatewayRuntimeCache {
  getJson<T>(key: string): Promise<T | null>;
  putJson<T>(key: string, value: T, options: { ttlMs: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface GatewayRuntimeCacheScope {
  entries: Map<string, unknown>;
  generation: number;
}

export interface GatewayRuntimeCacheOptions {
  cache?: GatewayRuntimeCache;
  cacheScope?: GatewayRuntimeCacheScope;
  ttlMs?: number;
  keyPrefix?: string;
  now?: () => number;
  runBackgroundTask?: (task: Promise<void>) => void;
}

interface CachedJson<T> {
  value: T;
  expiresAt: number;
}

const gatewayRuntimeMemoryCaches = new WeakMap<
  GatewayRuntimeCache,
  Map<string, CachedJson<unknown>>
>();
const defaultGatewayRuntimeCacheScope = createGatewayRuntimeCacheScope();

export function createGatewayRuntimeCacheScope(): GatewayRuntimeCacheScope {
  return { entries: new Map(), generation: 0 };
}

/** Configuration writes invalidate all snapshots owned by this database scope. */
export function invalidateGatewayRuntimeCacheScope(scope: GatewayRuntimeCacheScope): void {
  scope.generation += 1;
  scope.entries.clear();
}

export async function invalidateGatewayModelPricingCache(
  options: GatewayRuntimeCacheOptions,
  input: Pick<ModelPriceListInput, 'organizationId'>,
): Promise<void> {
  await deleteRuntimeCacheKey(
    options,
    modelPricingCacheKey(options, { ...input, providerId: null }),
  );
}

export function cacheGatewayProjectRuntimeResolver(
  resolver: GatewayProjectRuntimeResolver,
  options: GatewayRuntimeCacheOptions,
): GatewayProjectRuntimeResolver {
  const ttlMs = normalizedTtlMs(options.ttlMs);
  if (ttlMs <= 0) return resolver;
  const memoryCache = gatewayRuntimeMemoryCache(options) as Map<
    string,
    CachedJson<GatewayProjectRuntimeSnapshot | null>
  >;
  const pendingLoads = new Map<string, Promise<GatewayProjectRuntimeSnapshot | null>>();

  return async (input) => {
    const nowMs = now(options);
    const key = gatewayRuntimeCacheKey(options, 'project-runtime', [
      input.requestContext.organizationId,
    ]);
    const cachedEntry = readMemoryCachedJson<GatewayProjectRuntimeSnapshot | null>(
      memoryCache,
      key,
      nowMs,
    );
    if (cachedEntry.hit) return cachedEntry.value;

    const generation = options.cacheScope?.generation ?? 0;
    const cached = await loadCachedJson(pendingLoads, `${key}:${generation}`, async () => {
      const remote = await readCachedJson<GatewayProjectRuntimeSnapshot | null>(
        options,
        key,
        nowMs,
      );
      if (remote.hit) {
        writeMemoryCachedJson(memoryCache, key, {
          value: remote.value,
          expiresAt: remote.expiresAt,
        });
        return remote;
      }

      const value = (await resolver(input)) ?? null;
      const payload = { value, expiresAt: nowMs + ttlMs };
      if (generation === (options.cacheScope?.generation ?? 0)) {
        writeMemoryCachedJson(memoryCache, key, payload);
        await writeCachedJson(options, key, payload, ttlMs, input.runBackgroundTask);
      }
      return { hit: true as const, ...payload };
    });
    if (cached.hit) return cached.value;
    return null;
  };
}

export function cacheModelPricingStore(
  store: ModelPricingStore,
  options: GatewayRuntimeCacheOptions,
): ModelPricingStore {
  const ttlMs = normalizedTtlMs(options.ttlMs);
  if (ttlMs <= 0) return store;
  const memoryCache = gatewayRuntimeMemoryCache(options) as Map<
    string,
    CachedJson<OrganizationModelPriceRecord[]>
  >;
  const pendingLoads = new Map<string, Promise<OrganizationModelPriceRecord[]>>();

  return {
    list: async (input) => {
      if (input.providerId) return store.list(input);

      const nowMs = now(options);
      const key = modelPricingCacheKey(options, input);
      const cachedEntry = readMemoryCachedJson<OrganizationModelPriceRecord[]>(
        memoryCache,
        key,
        nowMs,
      );
      if (cachedEntry.hit) return cachedEntry.value;

      const cached = await loadCachedJson(pendingLoads, key, async () => {
        const remote = await readCachedJson<OrganizationModelPriceRecord[]>(options, key, nowMs);
        if (remote.hit) {
          writeMemoryCachedJson(memoryCache, key, {
            value: remote.value,
            expiresAt: remote.expiresAt,
          });
          return remote;
        }

        const value = await store.list(input);
        const payload = { value, expiresAt: nowMs + ttlMs };
        writeMemoryCachedJson(memoryCache, key, payload);
        await writeCachedJson(options, key, payload, ttlMs);
        return { hit: true as const, ...payload };
      });
      if (cached.hit) return cached.value;
      return [];
    },
    upsert: async (input) => {
      const value = await store.upsert(input);
      await invalidateGatewayModelPricingCache(options, input);
      return value;
    },
    delete: async (input) => {
      await store.delete(input);
      await invalidateGatewayModelPricingCache(options, input);
    },
    reset: async (input) => {
      await store.reset(input);
      await invalidateGatewayModelPricingCache(options, input);
    },
  };
}

function gatewayRuntimeMemoryCache(
  options: GatewayRuntimeCacheOptions,
): Map<string, CachedJson<unknown>> {
  if (options.cacheScope) {
    return options.cacheScope.entries as Map<string, CachedJson<unknown>>;
  }
  if (!options.cache) {
    return defaultGatewayRuntimeCacheScope.entries as Map<string, CachedJson<unknown>>;
  }

  const cache = options.cache;
  let memoryCache = gatewayRuntimeMemoryCaches.get(cache);
  if (!memoryCache) {
    memoryCache = new Map();
    gatewayRuntimeMemoryCaches.set(cache, memoryCache);
  }
  return memoryCache;
}

function readMemoryCachedJson<T>(
  cache: Map<string, CachedJson<T>>,
  key: string,
  nowMs: number,
): { hit: true; value: T; expiresAt: number } | { hit: false } {
  const payload = cache.get(key);
  if (!payload || payload.expiresAt <= nowMs) {
    cache.delete(key);
    return { hit: false };
  }
  return { hit: true, value: payload.value, expiresAt: payload.expiresAt };
}

function writeMemoryCachedJson<T>(
  cache: Map<string, CachedJson<T>>,
  key: string,
  payload: CachedJson<T>,
): void {
  cache.set(key, payload);
  while (cache.size > MAX_GATEWAY_RUNTIME_L1_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) return;
    cache.delete(oldest);
  }
}

async function loadCachedJson<T>(
  pendingLoads: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<{ hit: true; value: T; expiresAt: number } | { hit: false }>,
): Promise<{ hit: true; value: T; expiresAt: number } | { hit: false }> {
  const pending = pendingLoads.get(key);
  if (pending) {
    return { hit: true, value: await pending, expiresAt: Number.POSITIVE_INFINITY };
  }

  const loaded = load();
  pendingLoads.set(
    key,
    loaded.then((value) => {
      if (!value.hit) throw new Error(`Gateway runtime cache load missed for ${key}`);
      return value.value;
    }),
  );
  try {
    return await loaded;
  } finally {
    pendingLoads.delete(key);
  }
}

async function readCachedJson<T>(
  options: GatewayRuntimeCacheOptions,
  key: string,
  nowMs: number,
): Promise<{ hit: true; value: T; expiresAt: number } | { hit: false }> {
  const cache = options.cache;
  if (!cache) return { hit: false };

  const payload = await cache.getJson<CachedJson<T>>(key).catch(() => null);
  if (!isCachedJson(payload) || payload.expiresAt <= nowMs) return { hit: false };
  return { hit: true, value: payload.value, expiresAt: payload.expiresAt };
}

async function writeCachedJson<T>(
  options: GatewayRuntimeCacheOptions,
  key: string,
  payload: CachedJson<T>,
  ttlMs: number,
  requestBackgroundTask?: (task: Promise<void>) => void,
): Promise<void> {
  const cache = options.cache;
  if (!cache) return;

  const task = cache.putJson(key, payload, { ttlMs }).catch(() => undefined);
  const runBackgroundTask = requestBackgroundTask ?? options.runBackgroundTask;
  if (runBackgroundTask) {
    runBackgroundTask(task);
    return;
  }
  await task;
}

async function deleteRuntimeCacheKey(
  options: GatewayRuntimeCacheOptions,
  key: string,
): Promise<void> {
  gatewayRuntimeMemoryCache(options).delete(key);
  const cache = options.cache;
  if (!cache?.delete) return;
  await cache.delete(key).catch(() => undefined);
}

function isCachedJson<T>(value: unknown): value is CachedJson<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'value' in value &&
    typeof (value as { expiresAt?: unknown }).expiresAt === 'number'
  );
}

function modelPricingCacheKey(
  options: GatewayRuntimeCacheOptions,
  input: Pick<ModelPriceListInput, 'organizationId' | 'providerId'>,
): string {
  return gatewayRuntimeCacheKey(options, 'model-pricing', [
    input.organizationId,
    input.providerId ?? 'all',
  ]);
}

function gatewayRuntimeCacheKey(
  options: GatewayRuntimeCacheOptions,
  kind: string,
  parts: readonly string[],
): string {
  return [
    options.keyPrefix ?? DEFAULT_GATEWAY_RUNTIME_CACHE_PREFIX,
    GATEWAY_RUNTIME_CACHE_VERSION,
    kind,
    ...parts.map((part) => encodeURIComponent(part)),
  ].join(':');
}

function normalizedTtlMs(value: number | undefined): number {
  return Math.max(0, value ?? DEFAULT_GATEWAY_RUNTIME_CACHE_TTL_MS);
}

function now(options: GatewayRuntimeCacheOptions): number {
  return options.now?.() ?? Date.now();
}
