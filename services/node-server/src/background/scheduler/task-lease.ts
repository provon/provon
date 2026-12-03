import { randomUUID } from 'node:crypto';
import type { BackgroundCoordinatorLeaseStore } from '@provon/meta-store/background/coordinator-lease-store';
import type { PeriodicTaskLease } from './periodic-task.js';

export type CoordinatorLeaseFactory = (
  coordinatorKey: string,
  scheduleEveryMs: number,
) => PeriodicTaskLease;

export function createCoordinatorLeaseFactory(
  store: BackgroundCoordinatorLeaseStore,
  ownerId = randomUUID(),
): CoordinatorLeaseFactory {
  return (coordinatorKey, scheduleEveryMs) => ({
    coordinatorKey,
    ownerId,
    leaseMs: Math.max(30_000, scheduleEveryMs * 2),
    scheduleEveryMs,
    acquire: (input) => store.acquire(input),
    renew: (input) => store.renew(input),
    release: (input) => store.release(input),
  });
}
