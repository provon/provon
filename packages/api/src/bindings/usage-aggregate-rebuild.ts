import { USAGE_METERS, type UsageMeter } from '@provon/metering-store/usage/meters';
import type {
  MeteredUsageLedger,
  RebuildDailyBucket,
  RebuildUsageAggregatesResult,
} from '@provon/metering-store/usage/ledger';
import type { RawUsageFactDailyTotals } from '@provon/telemetry-store/usage/usage-fact-totals';

export interface RebuildUsageAggregatesOptions {
  readonly organizationId: string;
  /** Inclusive UTC day range; scope to one full billing period. */
  readonly startDay: string;
  readonly endDay: string;
  /** Period anchor to roll the daily totals into (natural month for OSS). */
  readonly periodStart: number;
  /**
   * Reads authoritative raw daily GROUP BY totals from the warehouse
   * (DuckDB on Node, Basin SQL on Cloudflare). The caller resolves the tenant
   * executor and the org's `usage_facts` table before invoking the rebuild.
   */
  readRawDailyTotals(): Promise<readonly RawUsageFactDailyTotals[]>;
  readonly ledger: MeteredUsageLedger;
}

/**
 * On-demand, manually-triggered aggregate rebuild (no cron). Recomputes the
 * daily/period accumulators from the raw per-record warehouse facts and
 * overwrites the covered rows. Raw totals are the source of truth, so this
 * repairs any divergence between the two layers after a partial failure.
 */
export async function rebuildUsageAggregates(
  options: RebuildUsageAggregatesOptions,
): Promise<RebuildUsageAggregatesResult> {
  const totals = await options.readRawDailyTotals();
  const daily: RebuildDailyBucket[] = totals.map(toRebuildBucket);
  return options.ledger.replaceUsageAggregates({
    organizationId: options.organizationId,
    startDay: options.startDay,
    endDay: options.endDay,
    periodStart: options.periodStart,
    daily,
  });
}

function toRebuildBucket(total: RawUsageFactDailyTotals): RebuildDailyBucket {
  if (!USAGE_METERS.includes(total.meter as UsageMeter)) {
    throw new Error(`Raw usage rebuild returned unknown meter: ${String(total.meter)}`);
  }
  return {
    projectId: total.projectId,
    meter: total.meter as UsageMeter,
    day: total.day,
    units: total.units,
    inputTokens: total.inputTokens,
    cacheReadInputTokens: total.cacheReadInputTokens,
    cacheCreationInputTokens: total.cacheCreationInputTokens,
    outputTokens: total.outputTokens,
    reasoningTokens: total.reasoningTokens,
  };
}
