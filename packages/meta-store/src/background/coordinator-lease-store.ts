import { and, eq, isNull, lte, or } from 'drizzle-orm';
import type { BackgroundCoordinatorDb } from '../db/scopes.js';
import { backgroundCoordinatorLeases } from '../schema/background-coordinator.js';

export interface BackgroundCoordinatorLeaseStore {
  acquire(input: {
    coordinatorKey: string;
    ownerId: string;
    leaseMs: number;
    scheduleEveryMs: number;
    nowMs?: number;
  }): Promise<boolean>;
  renew(input: {
    coordinatorKey: string;
    ownerId: string;
    leaseMs: number;
    nowMs?: number;
  }): Promise<boolean>;
  release(input: { coordinatorKey: string; ownerId: string; nowMs?: number }): Promise<boolean>;
}

export class DrizzleBackgroundCoordinatorLeaseStore implements BackgroundCoordinatorLeaseStore {
  constructor(private readonly db: BackgroundCoordinatorDb) {}

  async acquire(input: {
    coordinatorKey: string;
    ownerId: string;
    leaseMs: number;
    scheduleEveryMs: number;
    nowMs?: number;
  }): Promise<boolean> {
    const now = input.nowMs ?? Date.now();
    const result = await this.db
      .insert(backgroundCoordinatorLeases)
      .values({
        coordinatorKey: input.coordinatorKey,
        ownerId: input.ownerId,
        nextRunAt: now + input.scheduleEveryMs,
        lockedUntil: now + input.leaseMs,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: backgroundCoordinatorLeases.coordinatorKey,
        set: {
          ownerId: input.ownerId,
          nextRunAt: now + input.scheduleEveryMs,
          lockedUntil: now + input.leaseMs,
          updatedAt: now,
        },
        where: and(
          lte(backgroundCoordinatorLeases.nextRunAt, now),
          or(
            isNull(backgroundCoordinatorLeases.ownerId),
            eq(backgroundCoordinatorLeases.ownerId, input.ownerId),
            lte(backgroundCoordinatorLeases.lockedUntil, now),
          ),
        ),
      })
      .returning({ coordinatorKey: backgroundCoordinatorLeases.coordinatorKey });
    return result.length > 0;
  }

  async renew(input: {
    coordinatorKey: string;
    ownerId: string;
    leaseMs: number;
    nowMs?: number;
  }): Promise<boolean> {
    const now = input.nowMs ?? Date.now();
    const result = await this.db
      .update(backgroundCoordinatorLeases)
      .set({ lockedUntil: now + input.leaseMs, updatedAt: now })
      .where(
        and(
          eq(backgroundCoordinatorLeases.coordinatorKey, input.coordinatorKey),
          eq(backgroundCoordinatorLeases.ownerId, input.ownerId),
        ),
      )
      .returning({ coordinatorKey: backgroundCoordinatorLeases.coordinatorKey });
    return result.length > 0;
  }

  async release(input: {
    coordinatorKey: string;
    ownerId: string;
    nowMs?: number;
  }): Promise<boolean> {
    const result = await this.db
      .update(backgroundCoordinatorLeases)
      .set({ ownerId: null, lockedUntil: null, updatedAt: input.nowMs ?? Date.now() })
      .where(
        and(
          eq(backgroundCoordinatorLeases.coordinatorKey, input.coordinatorKey),
          eq(backgroundCoordinatorLeases.ownerId, input.ownerId),
        ),
      )
      .returning({ coordinatorKey: backgroundCoordinatorLeases.coordinatorKey });
    return result.length > 0;
  }
}
