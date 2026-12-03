import { describe, expect, it, vi } from 'vitest';
import type {
  GatewayProjectRuntimeResolver,
  GatewayProjectRuntimeSnapshot,
} from '@provon/gateway/routing/types';
import type { ModelPricingStore, ProjectModelPriceRecord } from '@provon/model-pricing/types';
import {
  cacheGatewayProjectRuntimeResolver,
  cacheModelPricingStore,
  createGatewayRuntimeCacheScope,
  invalidateGatewayModelPricingCache,
  invalidateGatewayRuntimeCacheScope,
  type GatewayRuntimeCache,
} from './cache.js';

describe('gateway runtime cache', () => {
  it('does not repopulate an invalidated scope with an in-flight stale snapshot', async () => {
    const scope = createGatewayRuntimeCacheScope();
    let release!: (value: GatewayProjectRuntimeSnapshot) => void;
    let loads = 0;
    const resolver: GatewayProjectRuntimeResolver = async () => {
      loads += 1;
      if (loads === 1)
        return new Promise((resolve) => {
          release = resolve;
        });
      return runtimeSnapshot({ updatedAt: loads });
    };
    const cached = cacheGatewayProjectRuntimeResolver(resolver, { cacheScope: scope });
    const stale = cached(runtimeInput());
    await vi.waitFor(() => expect(loads).toBe(1));
    invalidateGatewayRuntimeCacheScope(scope);
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 2 });
    release(runtimeSnapshot({ updatedAt: 1 }));
    await stale;
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 2 });
    expect(loads).toBe(2);
  });

  it('reloads a cached snapshot after a scope invalidation', async () => {
    const scope = createGatewayRuntimeCacheScope();
    let loads = 0;
    const cached = cacheGatewayProjectRuntimeResolver(
      async () => runtimeSnapshot({ updatedAt: ++loads }),
      { cacheScope: scope },
    );
    await cached(runtimeInput());
    await cached(runtimeInput());
    expect(loads).toBe(1);
    invalidateGatewayRuntimeCacheScope(scope);
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 2 });
  });

  it('caches project runtime snapshots until ttl expiry', async () => {
    let nowMs = 1_000;
    let loads = 0;
    const cache = new MemoryGatewayRuntimeCache();
    const resolver: GatewayProjectRuntimeResolver = async () => {
      loads += 1;
      return runtimeSnapshot({ updatedAt: loads });
    };
    const cached = cacheGatewayProjectRuntimeResolver(resolver, {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => nowMs,
    });

    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 1 });
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 1 });
    expect(loads).toBe(1);
    expect(cache.gets).toBe(1);

    nowMs = 2_001;
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 2 });
    expect(loads).toBe(2);
    expect(cache.gets).toBe(2);
  });

  it('coalesces concurrent project runtime cache misses', async () => {
    let loads = 0;
    const cache = new MemoryGatewayRuntimeCache();
    const resolver: GatewayProjectRuntimeResolver = async () => {
      loads += 1;
      await new Promise((resolve) => setTimeout(resolve, 1));
      return runtimeSnapshot({ updatedAt: loads });
    };
    const cached = cacheGatewayProjectRuntimeResolver(resolver, {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => 1_000,
    });

    const [first, second] = await Promise.all([cached(runtimeInput()), cached(runtimeInput())]);

    expect(first?.updatedAt).toBe(1);
    expect(second?.updatedAt).toBe(1);
    expect(loads).toBe(1);
    expect(cache.gets).toBe(1);
  });

  it('caches project runtime snapshots in L1 without an external cache', async () => {
    let loads = 0;
    const resolver: GatewayProjectRuntimeResolver = async () => {
      loads += 1;
      return runtimeSnapshot({ updatedAt: loads });
    };
    const cacheScope = createGatewayRuntimeCacheScope();
    const cached = cacheGatewayProjectRuntimeResolver(resolver, {
      cacheScope,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => 1_000,
    });

    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 1 });
    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 1 });

    expect(loads).toBe(1);
    expect(cacheScope.entries.size).toBe(1);
  });

  it('schedules external project runtime cache writes in the background', async () => {
    const cache = new BlockingPutGatewayRuntimeCache();
    const runBackgroundTask = vi.fn();
    const resolver: GatewayProjectRuntimeResolver = async () => runtimeSnapshot({ updatedAt: 1 });
    const cached = cacheGatewayProjectRuntimeResolver(resolver, {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => 1_000,
      runBackgroundTask,
    });

    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 1 });

    expect(cache.puts).toBe(1);
    expect(runBackgroundTask).toHaveBeenCalledOnce();
    expect(runBackgroundTask).toHaveBeenCalledWith(expect.any(Promise));
  });

  it('falls open when cached project runtime JSON is malformed', async () => {
    const cache = new MemoryGatewayRuntimeCache();
    cache.values.set('test:v2:project-runtime:proj_1', { invalid: true });
    const resolver = vi.fn<GatewayProjectRuntimeResolver>(async () =>
      runtimeSnapshot({ updatedAt: 42 }),
    );
    const cached = cacheGatewayProjectRuntimeResolver(resolver, {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => 1_000,
    });

    await expect(cached(runtimeInput())).resolves.toMatchObject({ updatedAt: 42 });
    expect(resolver).toHaveBeenCalledOnce();
  });

  it('caches project model pricing lists and invalidates them on writes', async () => {
    let nowMs = 1_000;
    const cache = new MemoryGatewayRuntimeCache();
    const store: ModelPricingStore = {
      list: vi.fn(async () => [modelPrice({ updatedAt: nowMs })]),
      upsert: vi.fn(async () => modelPrice({ updatedAt: nowMs + 1 })),
      delete: vi.fn(async () => undefined),
      reset: vi.fn(async () => undefined),
    };
    const cached = cacheModelPricingStore(store, {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => nowMs,
    });

    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_000 }]);
    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_000 }]);
    expect(store.list).toHaveBeenCalledTimes(1);
    expect(cache.gets).toBe(1);

    nowMs = 1_500;
    await cached.upsert({
      ...priceListInput(),
      providerId: 'test-provider',
      modelId: 'gpt-test',
      pricingTiers: [],
    });
    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_500 }]);
    expect(store.list).toHaveBeenCalledTimes(2);
  });

  it('caches project model pricing lists in L1 without an external cache', async () => {
    const store: ModelPricingStore = {
      list: vi.fn(async () => [modelPrice({ updatedAt: 1_000 })]),
      upsert: vi.fn(async () => modelPrice({ updatedAt: 1_001 })),
      delete: vi.fn(async () => undefined),
      reset: vi.fn(async () => undefined),
    };
    const cacheScope = createGatewayRuntimeCacheScope();
    const cached = cacheModelPricingStore(store, {
      cacheScope,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => 1_000,
    });

    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_000 }]);
    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_000 }]);

    expect(store.list).toHaveBeenCalledOnce();
    expect(cacheScope.entries.size).toBe(1);
  });

  it('supports explicit project model pricing invalidation', async () => {
    let nowMs = 1_000;
    const cache = new MemoryGatewayRuntimeCache();
    const store: ModelPricingStore = {
      list: vi.fn(async () => [modelPrice({ updatedAt: nowMs })]),
      upsert: vi.fn(async () => modelPrice({ updatedAt: nowMs + 1 })),
      delete: vi.fn(async () => undefined),
      reset: vi.fn(async () => undefined),
    };
    const options = {
      cache,
      keyPrefix: 'test',
      ttlMs: 1_000,
      now: () => nowMs,
    };
    const cached = cacheModelPricingStore(store, options);

    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_000 }]);
    nowMs = 1_100;
    await invalidateGatewayModelPricingCache(options, priceListInput());
    await expect(cached.list(priceListInput())).resolves.toMatchObject([{ updatedAt: 1_100 }]);

    expect(store.list).toHaveBeenCalledTimes(2);
    expect(cache.deletes).toEqual(['test:v2:model-pricing:org_1:proj_1:all']);
  });

  it('bypasses model pricing cache for provider-scoped reads', async () => {
    const cache = new MemoryGatewayRuntimeCache();
    const store: ModelPricingStore = {
      list: vi.fn(async () => [modelPrice({ updatedAt: Date.now() })]),
      upsert: vi.fn(async () => modelPrice({ updatedAt: Date.now() })),
      delete: vi.fn(async () => undefined),
      reset: vi.fn(async () => undefined),
    };
    const cached = cacheModelPricingStore(store, { cache, keyPrefix: 'test' });

    await cached.list({ ...priceListInput(), providerId: 'openai' });
    await cached.list({ ...priceListInput(), providerId: 'openai' });

    expect(store.list).toHaveBeenCalledTimes(2);
    expect(cache.values.size).toBe(0);
  });
});

class MemoryGatewayRuntimeCache implements GatewayRuntimeCache {
  readonly values = new Map<string, unknown>();
  readonly deletes: string[] = [];
  gets = 0;

  async getJson<T>(key: string): Promise<T | null> {
    this.gets += 1;
    return (this.values.get(key) as T | undefined) ?? null;
  }

  async putJson<T>(key: string, value: T): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.deletes.push(key);
    this.values.delete(key);
  }
}

class BlockingPutGatewayRuntimeCache extends MemoryGatewayRuntimeCache {
  puts = 0;

  override async putJson<T>(_key: string, _value: T): Promise<void> {
    this.puts += 1;
    await new Promise(() => undefined);
  }
}

function runtimeInput() {
  return {
    requestContext: {
      organizationId: 'org_1',
      projectId: 'proj_1',
      actor: { type: 'system' },
    },
    path: '/v1/chat/completions',
    request: new Request('https://gateway.test/v1/chat/completions'),
  } as Parameters<GatewayProjectRuntimeResolver>[0];
}

function runtimeSnapshot(input: { updatedAt: number }): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: 'org_1',
    projectId: 'proj_1',
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: input.updatedAt,
  };
}

function priceListInput() {
  return {
    organizationId: 'org_1',
    projectId: 'proj_1',
  };
}

function modelPrice(input: { updatedAt: number }): ProjectModelPriceRecord {
  return {
    id: 'mp_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    providerId: 'test-provider',
    modelId: 'gpt-test',
    pricingTiers: [],
    source: 'project_custom',
    baseModelPriceId: null,
    createdAt: 0,
    updatedAt: input.updatedAt,
  };
}
