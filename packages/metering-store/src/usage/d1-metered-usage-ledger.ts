import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type {
  CommitUsageFactsInput,
  CommitUsageFactsResult,
  MeteredUsageLedger,
  PruneUsageReceiptsInput,
  PruneUsageReceiptsResult,
  PendingUsageFactsQuery,
  PendingUsageFact,
  AcknowledgeUsageFactsInput,
  RebuildUsageAggregatesInput,
  RebuildUsageAggregatesResult,
} from './ledger.js';
import {
  assertUsageReplayDeadline,
  DEFAULT_USAGE_REPLAY_WINDOW_MS,
  prepareUsageReceipts,
  type UsageLedgerOptions,
} from './receipts.js';
import {
  buildRebuildAggregates,
  prepareUsageAggregates,
  positiveSafeInteger,
} from './aggregates.js';
import type { MeteringDb } from '../db/metering-db.js';
import { usageFactReceipts, usageFactDaily, usageFactPeriod } from '../schema/index.js';
import {
  dailyIncrementSet,
  periodIncrementSet,
  readModelTokenUsageInWindow,
  readPeriodUsage,
  readUsageInWindow,
} from './aggregate-queries.js';
import {
  acknowledgeDeliveredReceipts,
  comparePendingReceipts,
  pruneDeliveredReceipts,
  recordReceiptDeliveryAttempts,
  selectPendingReceipts,
  toPendingUsageFact,
} from './receipt-queries.js';

// D1 bounds one statement to roughly 100 bound variables. Aggregate rows bind
// 11 columns, receipt inserts 6; selects/deletes chunk on the same ceiling.
const AGGREGATE_CHUNK_ROWS = 9;
const MARKER_CHUNK_IDS = 30;
const RECEIPT_CHUNK_ROWS = 15;
const RECEIPTS_PER_ATOMIC_BATCH = 200;
// D1 batches execute atomically; keep one atomic batch under the statement cap.
const MAX_BATCH_STATEMENTS = 90;

/**
 * D1 ledger: D1 has no interactive transaction, so each commit request is
 * split into bounded atomic `batch()` groups. A failed group rolls back only
 * its own receipts and increments; retry skips the already-committed groups.
 */
export class D1MeteredUsageLedger implements MeteredUsageLedger {
  constructor(
    private readonly db: MeteringDb,
    private readonly options: UsageLedgerOptions = {},
  ) {}

  async commitUsageFacts(input: CommitUsageFactsInput): Promise<CommitUsageFactsResult> {
    const now = this.options.now?.() ?? Date.now();
    const receipts = prepareUsageReceipts(
      input,
      now,
      this.options.replayWindowMs ?? DEFAULT_USAGE_REPLAY_WINDOW_MS,
    );
    if (receipts.length === 0) return { committed: false, factsCommitted: 0 };

    const existing = new Set<string>();
    for (let offset = 0; offset < receipts.length; offset += MARKER_CHUNK_IDS) {
      const chunk = receipts.slice(offset, offset + MARKER_CHUNK_IDS).map((receipt) => receipt.id);
      const rows = await this.db
        .select({ id: usageFactReceipts.id })
        .from(usageFactReceipts)
        .where(inArray(usageFactReceipts.id, chunk));
      for (const row of rows) existing.add(row.id);
    }

    const newReceipts = receipts.filter((receipt) => !existing.has(receipt.id));
    // Validate all deadlines before executing any of the atomic groups.
    assertUsageReplayDeadline(newReceipts, now);
    if (newReceipts.length === 0) return { committed: false, factsCommitted: 0 };

    let factsCommitted = 0;
    // Plain receipt INSERTs arbitrate concurrent deliveries. A primary-key
    // conflict rolls back the entire group, including its aggregate increments.
    // Successfully committed earlier groups remain recoverable through receipts.
    for (const group of chunks(newReceipts, RECEIPTS_PER_ATOMIC_BATCH)) {
      const committedFacts = group.map((receipt) => receipt.payload);
      const aggregates = prepareUsageAggregates(committedFacts, now, input.periodStart);

      const statements = [
        ...chunks(group, RECEIPT_CHUNK_ROWS).map((rows) =>
          this.db.insert(usageFactReceipts).values(rows),
        ),
        ...chunks(aggregates.daily, AGGREGATE_CHUNK_ROWS).map((rows) =>
          this.db
            .insert(usageFactDaily)
            .values(rows)
            .onConflictDoUpdate({
              target: [
                usageFactDaily.organizationId,
                usageFactDaily.projectId,
                usageFactDaily.meter,
                usageFactDaily.day,
              ],
              set: dailyIncrementSet,
            }),
        ),
        ...chunks(aggregates.period, AGGREGATE_CHUNK_ROWS).map((rows) =>
          this.db
            .insert(usageFactPeriod)
            .values(rows)
            .onConflictDoUpdate({
              target: [
                usageFactPeriod.organizationId,
                usageFactPeriod.projectId,
                usageFactPeriod.meter,
                usageFactPeriod.periodStart,
              ],
              set: periodIncrementSet,
            }),
        ),
      ];

      if (statements.length > MAX_BATCH_STATEMENTS) {
        // RECEIPTS_PER_ATOMIC_BATCH bounds even one aggregate row per fact.
        throw new Error('Usage fact commit exceeded the atomic D1 batch statement limit');
      }
      await this.db.batch(statements as never);
      factsCommitted += committedFacts.length;
    }

    return { committed: true, factsCommitted };
  }

  getUsage(input: Parameters<MeteredUsageLedger['getUsage']>[0]) {
    return readUsageInWindow(this.db, input);
  }

  getModelTokenUsage(input: Parameters<MeteredUsageLedger['getModelTokenUsage']>[0]) {
    return readModelTokenUsageInWindow(this.db, input);
  }

  getPeriodUsage(input: Parameters<MeteredUsageLedger['getPeriodUsage']>[0]) {
    return readPeriodUsage(this.db, input);
  }

  async listPendingUsageFacts(input: PendingUsageFactsQuery): Promise<PendingUsageFact[]> {
    positiveSafeInteger(input.limit, 'Pending usage fact limit');
    if (input.ids?.length === 0) return [];
    const rows = input.ids
      ? (
          await Promise.all(
            chunks([...new Set(input.ids)], MARKER_CHUNK_IDS).map((ids) =>
              selectPendingReceipts(this.db, input.limit, ids),
            ),
          )
        )
          .flat()
          .sort(comparePendingReceipts)
          .slice(0, input.limit)
      : await selectPendingReceipts(this.db, input.limit);
    return rows.map(toPendingUsageFact);
  }

  async recordUsageDeliveryAttempt(input: AcknowledgeUsageFactsInput): Promise<void> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    await recordReceiptDeliveryAttempts(this.db, input.ids, now, MARKER_CHUNK_IDS);
  }

  async acknowledgeUsageFacts(input: AcknowledgeUsageFactsInput): Promise<void> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    await acknowledgeDeliveredReceipts(this.db, input.ids, now, MARKER_CHUNK_IDS);
  }

  async pruneUsageReceipts(input: PruneUsageReceiptsInput): Promise<PruneUsageReceiptsResult> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    const deleted = await pruneDeliveredReceipts(this.db, now, 30);
    return { deleted };
  }

  async replaceUsageAggregates(
    input: RebuildUsageAggregatesInput,
  ): Promise<RebuildUsageAggregatesResult> {
    const aggregates = buildRebuildAggregates(
      input.organizationId,
      input.periodStart,
      input.startDay,
      input.endDay,
      input.daily,
      Date.now(),
    );

    // D1 exposes only an atomic batch; the deletes and the rebuilt inserts must
    // land in one batch so a failure cannot leave the window empty.
    const statements = [
      this.db
        .delete(usageFactDaily)
        .where(
          and(
            eq(usageFactDaily.organizationId, input.organizationId),
            gte(usageFactDaily.day, input.startDay),
            lte(usageFactDaily.day, input.endDay),
          ),
        ),
      this.db
        .delete(usageFactPeriod)
        .where(
          and(
            eq(usageFactPeriod.organizationId, input.organizationId),
            eq(usageFactPeriod.periodStart, input.periodStart),
          ),
        ),
      ...chunks(aggregates.daily, AGGREGATE_CHUNK_ROWS).map((rows) =>
        this.db.insert(usageFactDaily).values(rows),
      ),
      ...chunks(aggregates.period, AGGREGATE_CHUNK_ROWS).map((rows) =>
        this.db.insert(usageFactPeriod).values(rows),
      ),
    ];

    for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
      await this.db.batch(statements.slice(offset, offset + MAX_BATCH_STATEMENTS) as never);
    }
    return {
      dailyRows: aggregates.daily.length,
      periodRows: aggregates.period.length,
    };
  }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    out.push(items.slice(offset, offset + size));
  }
  return out;
}
