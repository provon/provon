import type { FindingResolutionStatus, FindingReviewStatus, FindingSeverity } from './types.js';
import type { FindingQueue, FindingTracker } from './store.js';
import type { FindingStage } from '../taxonomy/finding-types.js';

/**
 * Time-bucketed finding volume read model, backing the Findings page
 * "Finding volume" chart the same way the trace-summary stats read model backs
 * the Traces page "Trace volume" chart.
 *
 * A finding is attributed to the bucket containing its `lastSeenAt` timestamp.
 * The aggregation accepts the same queue, search, severity, category, review,
 * resolution, and score filters as the Findings list so the chart and table
 * describe the same result set.
 */

/** Severities treated as "high severity" in the stacked volume chart. */
export const HIGH_FINDING_SEVERITIES = ['critical', 'high'] as const;

export interface FindingStatsRange {
  startMs: number;
  endMs: number;
}

export interface FindingStatsBucket {
  bucketStartMs: number;
  findingCount: number;
  /** Findings whose current severity is critical or high. */
  highSeverityCount: number;
}

export interface FindingStats {
  startMs: number;
  endMs: number;
  bucketMs: number;
  /** Non-empty buckets only, ordered ascending; empty buckets are filled by the client. */
  buckets: FindingStatsBucket[];
}

export interface GetFindingStatsOptions {
  range: FindingStatsRange;
  bucketMs: number;
  queue?: FindingQueue;
  reviewStatus?: FindingReviewStatus;
  resolutionStatus?: FindingResolutionStatus;
  /** Restrict the aggregation to these severities. */
  severities?: FindingSeverity[];
  stages?: FindingStage[];
  trackers?: FindingTracker[];
  searchText?: string;
  minScore?: number;
}

const STATS_BUCKET_INTERVALS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  3 * 60 * 60_000,
  6 * 60 * 60_000,
  12 * 60 * 60_000,
  24 * 60 * 60_000,
  7 * 24 * 60 * 60_000,
  30 * 24 * 60 * 60_000,
] as const;

/** Targets roughly 48 buckets across the selected range. */
export function findingStatsBucketMs(range: FindingStatsRange): number {
  const target = Math.max(1, (range.endMs - range.startMs) / 48);
  return (
    STATS_BUCKET_INTERVALS_MS.find((interval) => interval >= target) ??
    STATS_BUCKET_INTERVALS_MS.at(-1)!
  );
}

export function normalizeFindingStatsBucketMs(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}
