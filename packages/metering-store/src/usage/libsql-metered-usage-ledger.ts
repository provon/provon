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
  pruneDeliveredReceipts,
  recordReceiptDeliveryAttempts,
  selectPendingReceipts,
  toPendingUsageFact,
} from './receipt-queries.js';

const MARKER_CHUNK_SIZE = 400;
const PRUNE_CHUNK_SIZE = 500;

/**
 * libSQL/SQLite ledger: one interactive transaction covers the full commit
 * request, so receipt inserts and aggregate increments commit atomically.
 */
export class LibsqlMeteredUsageLedger implements MeteredUsageLedger {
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

    return this.db.transaction(async (tx) => {
      const existing = new Set<string>();
      for (let offset = 0; offset < receipts.length; offset += MARKER_CHUNK_SIZE) {
        const chunk = receipts
          .slice(offset, offset + MARKER_CHUNK_SIZE)
          .map((receipt) => receipt.id);
        const rows = await tx
          .select({ id: usageFactReceipts.id })
          .from(usageFactReceipts)
          .where(inArray(usageFactReceipts.id, chunk));
        for (const row of rows) existing.add(row.id);
      }

      const newReceipts = receipts.filter((receipt) => !existing.has(receipt.id));
      assertUsageReplayDeadline(newReceipts, now);
      if (newReceipts.length === 0) return { committed: false, factsCommitted: 0 };

      for (let offset = 0; offset < newReceipts.length; offset += MARKER_CHUNK_SIZE) {
        await tx
          .insert(usageFactReceipts)
          .values(newReceipts.slice(offset, offset + MARKER_CHUNK_SIZE))
          .run();
      }

      const committedFacts = newReceipts.map((receipt) => receipt.payload);
      const aggregates = prepareUsageAggregates(committedFacts, now, input.periodStart);

      await tx
        .insert(usageFactDaily)
        .values([...aggregates.daily])
        .onConflictDoUpdate({
          target: [
            usageFactDaily.organizationId,
            usageFactDaily.projectId,
            usageFactDaily.meter,
            usageFactDaily.day,
          ],
          set: dailyIncrementSet,
        })
        .run();
      await tx
        .insert(usageFactPeriod)
        .values([...aggregates.period])
        .onConflictDoUpdate({
          target: [
            usageFactPeriod.organizationId,
            usageFactPeriod.projectId,
            usageFactPeriod.meter,
            usageFactPeriod.periodStart,
          ],
          set: periodIncrementSet,
        })
        .run();

      return { committed: true, factsCommitted: committedFacts.length };
    });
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
    const rows = await selectPendingReceipts(this.db, input.limit, input.ids);
    return rows.map(toPendingUsageFact);
  }

  async recordUsageDeliveryAttempt(input: AcknowledgeUsageFactsInput): Promise<void> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    await recordReceiptDeliveryAttempts(this.db, input.ids, now, MARKER_CHUNK_SIZE);
  }

  async acknowledgeUsageFacts(input: AcknowledgeUsageFactsInput): Promise<void> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    await acknowledgeDeliveredReceipts(this.db, input.ids, now, MARKER_CHUNK_SIZE);
  }

  async pruneUsageReceipts(input: PruneUsageReceiptsInput): Promise<PruneUsageReceiptsResult> {
    const now = input.now ?? this.options.now?.() ?? Date.now();
    const deleted = await pruneDeliveredReceipts(this.db, now, PRUNE_CHUNK_SIZE);
    return { deleted };
  }

  async replaceUsageAggregates(
    input: RebuildUsageAggregatesInput,
  ): Promise<RebuildUsageAggregatesResult> {
    const now = Date.now();
    const aggregates = buildRebuildAggregates(
      input.organizationId,
      input.periodStart,
      input.startDay,
      input.endDay,
      input.daily,
      now,
    );

    return this.db.transaction(async (tx) => {
      await tx
        .delete(usageFactDaily)
        .where(
          and(
            eq(usageFactDaily.organizationId, input.organizationId),
            gte(usageFactDaily.day, input.startDay),
            lte(usageFactDaily.day, input.endDay),
          ),
        )
        .run();
      await tx
        .delete(usageFactPeriod)
        .where(
          and(
            eq(usageFactPeriod.organizationId, input.organizationId),
            eq(usageFactPeriod.periodStart, input.periodStart),
          ),
        )
        .run();

      if (aggregates.daily.length > 0) {
        await tx.insert(usageFactDaily).values(aggregates.daily).run();
      }
      if (aggregates.period.length > 0) {
        await tx.insert(usageFactPeriod).values(aggregates.period).run();
      }

      return {
        dailyRows: aggregates.daily.length,
        periodRows: aggregates.period.length,
      };
    });
  }
}
