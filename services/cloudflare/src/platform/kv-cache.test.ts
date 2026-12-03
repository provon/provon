import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  createCloudflareGatewayRuntimeCache,
  type CloudflareKvNamespaceBinding,
} from './kv-cache.js';

describe('createCloudflareGatewayRuntimeCache', () => {
  it('stores JSON values with Cloudflare KV minimum ttl', async () => {
    const namespace = new MemoryKvNamespace();
    const cache = createCloudflareGatewayRuntimeCache(namespace);

    await cache.putJson('gateway:test', { ok: true }, { ttlMs: 30_000 });

    await expect(cache.getJson('gateway:test')).resolves.toEqual({ ok: true });
    expect(namespace.putOptions.get('gateway:test')).toEqual({ expirationTtl: 60 });
  });

  it('returns null for invalid JSON cache entries', async () => {
    const namespace = new MemoryKvNamespace();
    namespace.values.set('gateway:bad', '{');
    const cache = createCloudflareGatewayRuntimeCache(namespace);

    await expect(cache.getJson('gateway:bad')).resolves.toBeNull();
  });
});

describe('gateway runtime cache adapter in workerd', () => {
  it('uses the production gateway cache adapter against a local KV binding', async () => {
    const cache = createCloudflareGatewayRuntimeCache(env.PROVON_GATEWAY_CACHE);

    await cache.putJson('runtime', { version: 1 }, { ttlMs: 1 });
    await expect(cache.getJson('runtime')).resolves.toEqual({ version: 1 });
    await cache.delete?.('runtime');
    await expect(cache.getJson('runtime')).resolves.toBeNull();
  });
});

class MemoryKvNamespace implements CloudflareKvNamespaceBinding {
  readonly values = new Map<string, string>();
  readonly putOptions = new Map<string, { expirationTtl?: number } | undefined>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.values.set(key, value);
    this.putOptions.set(key, options);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}
