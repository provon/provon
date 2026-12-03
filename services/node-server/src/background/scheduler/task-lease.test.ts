import { describe, expect, it, vi } from 'vitest';
import type { BackgroundCoordinatorLeaseStore } from '@provon/meta-store/background/coordinator-lease-store';
import { createCoordinatorLeaseFactory } from './task-lease.js';

describe('createCoordinatorLeaseFactory', () => {
  it('shares one process owner while isolating coordinator keys', async () => {
    const store: BackgroundCoordinatorLeaseStore = {
      acquire: vi.fn().mockResolvedValue(true),
      renew: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(true),
    };
    const factory = createCoordinatorLeaseFactory(store, 'node-a');
    const retention = factory('data-retention', 10_000);
    const cleanup = factory('ingest-cleanup', 60_000);

    expect(retention).toMatchObject({
      coordinatorKey: 'data-retention',
      ownerId: 'node-a',
      leaseMs: 30_000,
      scheduleEveryMs: 10_000,
    });
    expect(cleanup).toMatchObject({
      coordinatorKey: 'ingest-cleanup',
      ownerId: 'node-a',
      leaseMs: 120_000,
      scheduleEveryMs: 60_000,
    });

    await retention.acquire({
      coordinatorKey: retention.coordinatorKey,
      ownerId: retention.ownerId,
      leaseMs: retention.leaseMs,
      scheduleEveryMs: retention.scheduleEveryMs,
      nowMs: 1,
    });
    expect(store.acquire).toHaveBeenCalledWith({
      coordinatorKey: 'data-retention',
      ownerId: 'node-a',
      leaseMs: 30_000,
      scheduleEveryMs: 10_000,
      nowMs: 1,
    });
  });
});
