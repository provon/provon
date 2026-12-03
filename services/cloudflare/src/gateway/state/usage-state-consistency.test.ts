import { describe, expect, it } from 'vitest';
import type { GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import { DurableObjectGatewayUsageRuntimeStateStore } from './usage-state.js';

type StorageValue = unknown;

function applyPut(
  target: Map<string, unknown>,
  key: string | Record<string, unknown>,
  value?: unknown,
): void {
  if (typeof key === 'object' && key !== null) {
    for (const [entryKey, entryValue] of Object.entries(key)) {
      target.set(entryKey, cloneValue(entryValue));
    }
    return;
  }
  target.set(key, cloneValue(value));
}

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * In-memory DurableObjectStorage double. The transaction callback commits a
 * pending map only when it resolves; a thrown callback discards the pending map,
 * mirroring workerd rollback semantics so a delete fault cannot leave a half
 * updated window counter behind.
 */
class FakeTransactionalStorage {
  private readonly values = new Map<string, StorageValue>();
  readonly deleteFailKeys = new Set<string>();

  async get(key: string | string[]): Promise<unknown> {
    if (Array.isArray(key)) {
      const result = new Map<string, unknown>();
      for (const item of key) {
        const value = this.values.get(item);
        if (value !== undefined) result.set(item, cloneValue(value));
      }
      return result;
    }
    return cloneValue(this.values.get(key));
  }

  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    applyPut(this.values, key, value);
  }

  async delete(key: string): Promise<void> {
    if (this.deleteFailKeys.has(key)) throw new Error('injected delete failure');
    this.values.delete(key);
  }

  async list(): Promise<{ values: () => Promise<unknown[]> }> {
    return { values: async () => [...this.values.values()] };
  }

  async transaction<T>(callback: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    const pending = new Map<string, unknown>();
    for (const [key, value] of this.values) pending.set(key, cloneValue(value));
    const tx: FakeTransaction = {
      get: async (key: string | string[]) => {
        if (Array.isArray(key)) {
          const result = new Map<string, unknown>();
          for (const item of key) {
            const value = pending.get(item);
            if (value !== undefined) result.set(item, cloneValue(value));
          }
          return result;
        }
        return cloneValue(pending.get(key));
      },
      put: async (key, value) => {
        applyPut(pending, key, value);
      },
      delete: async (key: string) => {
        if (this.deleteFailKeys.has(key)) throw new Error('injected delete failure');
        pending.delete(key);
      },
    };
    const result = await callback(tx);
    this.values.clear();
    for (const [key, value] of pending) this.values.set(key, value);
    return result;
  }

  keys(prefix: string): string[] {
    return [...this.values.keys()].filter((key) => key.startsWith(prefix));
  }

  raw(key: string): StorageValue | undefined {
    return this.values.get(key);
  }
}

interface FakeTransaction {
  get(key: string | string[]): Promise<unknown>;
  put(key: string | Record<string, unknown>, value?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

function policy(id: string, limitValue: number): GatewayUsagePolicy {
  return {
    id,
    organizationId: 'org_1',
    projectId: 'project_1',
    apiKeyId: null,
    model: null,
    metric: 'requests',
    mode: 'rate_limit',
    limitValue,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  };
}

function buildStore(): {
  store: DurableObjectGatewayUsageRuntimeStateStore;
  storage: FakeTransactionalStorage;
} {
  const storage = new FakeTransactionalStorage();
  const store = new DurableObjectGatewayUsageRuntimeStateStore(
    storage as unknown as ConstructorParameters<
      typeof DurableObjectGatewayUsageRuntimeStateStore
    >[0],
  );
  return { store, storage };
}

describe('Gateway usage state settle/cancel consistency', () => {
  it('settles a reservation atomically and keeps a replay settle idempotent', async () => {
    const { store } = buildStore();
    const usagePolicy = policy('p1', 10);
    const reserved = await store.reserve({
      requestId: 'request_1',
      policies: [usagePolicy],
      estimates: { requests: 1 },
      provider: null,
      model: null,
      nowMs: 65_000,
    });
    if (!reserved.ok) throw new Error('expected reserve to succeed');
    const reservation = reserved.reservations[0]!;

    await store.settle({
      reservations: [reservation],
      actuals: { requests: 1 },
      status: 200,
      nowMs: 66_000,
    });

    const usageAfterSettle = await store.listPolicyUsage({
      policies: [usagePolicy],
      nowMs: 66_000,
    });
    expect(usageAfterSettle[0]).toMatchObject({ reservedValue: 0, usedValue: 1 });

    // A retried settle cannot find the settled row and must not double count.
    await store.settle({
      reservations: [reservation],
      actuals: { requests: 1 },
      status: 200,
      nowMs: 67_000,
    });
    const usageAfterReplay = await store.listPolicyUsage({
      policies: [usagePolicy],
      nowMs: 67_000,
    });
    expect(usageAfterReplay[0]).toMatchObject({ reservedValue: 0, usedValue: 1 });
  });

  it('rolls back the window mutation when the reservation delete fails during settle', async () => {
    const { store, storage } = buildStore();
    const usagePolicy = policy('p1', 10);
    const reserved = await store.reserve({
      requestId: 'request_1',
      policies: [usagePolicy],
      estimates: { requests: 1 },
      provider: null,
      model: null,
      nowMs: 65_000,
    });
    if (!reserved.ok) throw new Error('expected reserve to succeed');
    const reservation = reserved.reservations[0]!;
    const reservationKey = storage.keys('reservation:')[0]!;
    storage.deleteFailKeys.add(reservationKey);

    await expect(
      store.settle({
        reservations: [reservation],
        actuals: { requests: 1 },
        status: 200,
        nowMs: 66_000,
      }),
    ).rejects.toThrow('injected delete failure');

    const usage = await store.listPolicyUsage({ policies: [usagePolicy], nowMs: 66_000 });
    expect(usage[0]).toMatchObject({ reservedValue: 1, usedValue: 0 });
    expect(storage.raw(reservationKey)).toBeDefined();
  });

  it('cancels a reservation atomically and keeps a replay cancel idempotent', async () => {
    const { store } = buildStore();
    const usagePolicy = policy('p1', 10);
    const reserved = await store.reserve({
      requestId: 'request_1',
      policies: [usagePolicy],
      estimates: { requests: 2 },
      provider: null,
      model: null,
      nowMs: 65_000,
    });
    if (!reserved.ok) throw new Error('expected reserve to succeed');
    const reservation = reserved.reservations[0]!;

    await store.cancel({
      reservations: [reservation],
      reason: 'test_cancel',
      nowMs: 66_000,
    });
    const usageAfterCancel = await store.listPolicyUsage({
      policies: [usagePolicy],
      nowMs: 66_000,
    });
    expect(usageAfterCancel[0]).toMatchObject({ reservedValue: 0, usedValue: 0 });

    await store.cancel({
      reservations: [reservation],
      reason: 'test_cancel_replay',
      nowMs: 67_000,
    });
    const usageAfterReplay = await store.listPolicyUsage({
      policies: [usagePolicy],
      nowMs: 67_000,
    });
    expect(usageAfterReplay[0]).toMatchObject({ reservedValue: 0, usedValue: 0 });
  });
});
