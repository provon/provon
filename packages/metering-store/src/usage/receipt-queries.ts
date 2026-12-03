import { and, asc, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { MeteringDb } from '../db/metering-db.js';
import { usageFactReceipts } from '../schema/index.js';
import type { MeteredUsageFactInput, PendingUsageFact } from './ledger.js';

/** One undelivered receipt row in the delivery-rotation order. */
export interface PendingReceiptRow {
  readonly id: string;
  readonly createdAt: number;
  readonly warehouseAttemptedAt: number;
  readonly payload: MeteredUsageFactInput | null;
}

/**
 * Select undelivered receipts, oldest delivery attempt first. Both backends
 * share the query and ordering; the D1 adapter additionally fans the `ids`
 * filter out over bind-variable-bounded chunks and merges with
 * {@link comparePendingReceipts}.
 */
export async function selectPendingReceipts(
  db: MeteringDb,
  limit: number,
  ids?: readonly string[],
): Promise<PendingReceiptRow[]> {
  return db
    .select()
    .from(usageFactReceipts)
    .where(
      and(
        isNull(usageFactReceipts.warehouseDeliveredAt),
        ids ? inArray(usageFactReceipts.id, [...ids]) : undefined,
      ),
    )
    .orderBy(
      asc(usageFactReceipts.warehouseAttemptedAt),
      asc(usageFactReceipts.createdAt),
      asc(usageFactReceipts.id),
    )
    .limit(limit);
}

/** Merge order for parallel id-chunk selects; mirrors the SQL ORDER BY. */
export function comparePendingReceipts(a: PendingReceiptRow, b: PendingReceiptRow): number {
  return (
    a.warehouseAttemptedAt - b.warehouseAttemptedAt ||
    a.createdAt - b.createdAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export function toPendingUsageFact(row: PendingReceiptRow): PendingUsageFact {
  return { id: row.id, fact: row.payload!, recordedAt: row.createdAt };
}

/** Rotate attempted deliveries behind unattempted receipts, retaining the payload. */
export async function recordReceiptDeliveryAttempts(
  db: MeteringDb,
  ids: readonly string[],
  now: number,
  chunkSize: number,
): Promise<void> {
  for (let offset = 0; offset < ids.length; offset += chunkSize) {
    await db
      .update(usageFactReceipts)
      .set({ warehouseAttemptedAt: now })
      .where(
        and(
          isNull(usageFactReceipts.warehouseDeliveredAt),
          inArray(usageFactReceipts.id, ids.slice(offset, offset + chunkSize)),
        ),
      )
      .run();
  }
}

/** Clear payloads only after a successful, idempotent warehouse append. */
export async function acknowledgeDeliveredReceipts(
  db: MeteringDb,
  ids: readonly string[],
  now: number,
  chunkSize: number,
): Promise<void> {
  for (let offset = 0; offset < ids.length; offset += chunkSize) {
    await db
      .update(usageFactReceipts)
      .set({ payload: null, warehouseDeliveredAt: now })
      .where(
        and(
          isNull(usageFactReceipts.warehouseDeliveredAt),
          inArray(usageFactReceipts.id, ids.slice(offset, offset + chunkSize)),
        ),
      )
      .run();
  }
}

/** Delete delivered receipts past their replay deadline in bounded chunks. */
export async function pruneDeliveredReceipts(
  db: MeteringDb,
  now: number,
  chunkSize: number,
): Promise<number> {
  let deleted = 0;
  for (;;) {
    const stale = await db
      .select({ id: usageFactReceipts.id })
      .from(usageFactReceipts)
      .where(
        and(
          isNotNull(usageFactReceipts.warehouseDeliveredAt),
          lte(usageFactReceipts.expiresAt, now),
        ),
      )
      .limit(chunkSize);
    if (stale.length === 0) break;
    await db
      .delete(usageFactReceipts)
      .where(
        inArray(
          usageFactReceipts.id,
          stale.map((row) => row.id),
        ),
      )
      .run();
    deleted += stale.length;
  }
  return deleted;
}
