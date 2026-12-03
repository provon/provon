import type { GatewayRuntimeCache } from '@provon/api/gateway/runtime/cache';

export interface CloudflareKvNamespaceBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export function createCloudflareGatewayRuntimeCache(
  namespace: CloudflareKvNamespaceBinding,
): GatewayRuntimeCache {
  return {
    async getJson<T>(key: string): Promise<T | null> {
      const value = await namespace.get(key);
      if (!value) return null;
      try {
        return JSON.parse(value) as T;
      } catch {
        return null;
      }
    },
    async putJson<T>(key: string, value: T, options: { ttlMs: number }): Promise<void> {
      await namespace.put(key, JSON.stringify(value), {
        expirationTtl: expirationTtlSeconds(options.ttlMs),
      });
    },
    async delete(key: string): Promise<void> {
      await namespace.delete(key);
    },
  };
}

function expirationTtlSeconds(ttlMs: number): number {
  return Math.max(60, Math.ceil(Math.max(1, ttlMs) / 1000));
}
