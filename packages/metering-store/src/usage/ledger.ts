import type { UsageMeter, MeteredUsageSummary } from './meters.js';
import type { TokenUsage, TokenUsageTotals } from './model-token-fact.js';
import { MODEL_TOKENS_METER } from './model-token-fact.js';

interface MeteredUsageFactBase {
  organizationId: string;
  projectId: string;
  /**
   * Stable identity of the metered object within its meter; the raw warehouse
   * stores it as `metered_object_id` and enforces org + meter + object idempotency.
   */
  meteredObjectId: string;
  usageUnits: number;
  /** Business occurrence time in epoch milliseconds; buckets derive from it. */
  occurredAt: number;
}

/**
 * One usage fact. A `model_tokens` fact additionally carries the exclusive
 * provider-aligned token usage; every other meter records only the scalar
 * unit count for the meter.
 */
export type MeteredUsageFactInput =
  | (MeteredUsageFactBase & {
      meter: typeof MODEL_TOKENS_METER;
      /** Caller model reference before routing; null when the source does not report it. */
      requestedModel: string | null;
      /** Actual provider/model reference after routing; null when unavailable. */
      resolvedModel: string | null;
      tokenUsage: TokenUsage;
    })
  | (MeteredUsageFactBase & {
      meter: Exclude<UsageMeter, typeof MODEL_TOKENS_METER>;
    });

export interface CommitUsageFactsInput {
  readonly facts: readonly MeteredUsageFactInput[];
  /** Explicit billing-period anchor; defaults to each fact's UTC natural month. */
  readonly periodStart?: number;
}

export interface CommitUsageFactsResult {
  /** False when every fact already has a receipt. Pending warehouse delivery can still be retried. */
  readonly committed: boolean;
  /** Number of newly inserted fact receipts. */
  readonly factsCommitted: number;
}

export interface UsagePeriodQuery {
  readonly organizationId: string;
  /** Period anchor in epoch milliseconds. */
  readonly periodStart: number;
}

export interface PruneUsageReceiptsInput {
  /** Delete only delivered receipts whose fixed replay deadline has passed. */
  readonly now?: number;
}

export interface PruneUsageReceiptsResult {
  readonly deleted: number;
}

/** Original committed fact retained only until the warehouse acknowledges it. */
export interface PendingUsageFact {
  readonly id: string;
  readonly fact: MeteredUsageFactInput;
  readonly recordedAt: number;
}

export interface PendingUsageFactsQuery {
  readonly limit: number;
  readonly ids?: readonly string[];
}

export interface AcknowledgeUsageFactsInput {
  readonly ids: readonly string[];
  readonly now?: number;
}

/**
 * One authoritative daily bucket recomputed from the raw warehouse table.
 * Measures mirror the daily table: the five token columns are non-null only
 * for `model_tokens` (and then sum to `units`).
 */
export interface RebuildDailyBucket {
  readonly projectId: string;
  readonly meter: UsageMeter;
  /** UTC `yyyy-MM-dd` key of the business day. */
  readonly day: string;
  readonly units: number;
  readonly inputTokens: number | null;
  readonly cacheReadInputTokens: number | null;
  readonly cacheCreationInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
}

export interface RebuildUsageAggregatesInput {
  readonly organizationId: string;
  /**
   * Inclusive UTC day range whose raw totals are authoritative. Daily rows for
   * the organization in this range are deleted then reinserted; scope it to one
   * full billing period so the period replacement stays correct.
   */
  readonly startDay: string;
  readonly endDay: string;
  /** Single period anchor the daily buckets roll up into (natural month for OSS). */
  readonly periodStart: number;
  /** Raw GROUP BY daily totals; may be empty to zero out the covered range. */
  readonly daily: readonly RebuildDailyBucket[];
}

export interface RebuildUsageAggregatesResult {
  readonly dailyRows: number;
  readonly periodRows: number;
}

/**
 * Aggregate-only metering persistence. Per-record facts live in the telemetry
 * warehouse (Iceberg/DuckDB); this store keeps the daily and period
 * accumulators plus per-fact receipts. Receipt payloads provide a durable
 * warehouse delivery backlog and are cleared after acknowledgment. Commercial debit,
 * wallet balance and plan allowances stay in the private SaaS layer.
 */
export interface MeteredUsageLedger {
  /**
   * Atomically insert one receipt per stable fact identity and increment the
   * aggregates. New facts beyond the replay window are rejected; existing
   * receipts remain recoverable even after their deadline.
   */
  commitUsageFacts(input: CommitUsageFactsInput): Promise<CommitUsageFactsResult>;
  /** Sum daily rows whose day falls inside the business-time window. */
  getUsage(input: { organizationId: string; start: Date; end: Date }): Promise<MeteredUsageSummary>;
  /** Physical token-usage totals from daily rows within the window. */
  getModelTokenUsage(input: {
    organizationId: string;
    start: Date;
    end: Date;
  }): Promise<TokenUsageTotals>;
  /** Real-time accumulator row for one billing period. */
  getPeriodUsage(input: UsagePeriodQuery): Promise<MeteredUsageSummary>;
  /** Pending facts survive pruning until the warehouse acknowledges them. */
  listPendingUsageFacts(input: PendingUsageFactsQuery): Promise<PendingUsageFact[]>;
  /** Rotate attempted deliveries behind unattempted facts, retaining the original payload and time. */
  recordUsageDeliveryAttempt(input: AcknowledgeUsageFactsInput): Promise<void>;
  /** Clear payloads only after a successful, idempotent warehouse append. */
  acknowledgeUsageFacts(input: AcknowledgeUsageFactsInput): Promise<void>;
  /** Prune expired, delivered receipts; aggregates are retained forever. */
  pruneUsageReceipts(input: PruneUsageReceiptsInput): Promise<PruneUsageReceiptsResult>;
  /**
   * On-demand rebuild: overwrite daily rows for the covered day range and the
   * single period anchor with recomputed raw totals. Unlike commit, this is a
   * full replacement (delete + insert), not an increment, and writes no receipts.
   */
  replaceUsageAggregates(input: RebuildUsageAggregatesInput): Promise<RebuildUsageAggregatesResult>;
}
