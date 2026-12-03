import { and, eq, gte, lte, sql, sum } from 'drizzle-orm';
import type { MeteringDb } from '../db/metering-db.js';
import { usageFactDaily, usageFactPeriod } from '../schema/index.js';
import type { UsagePeriodQuery } from './ledger.js';
import type { MeteredUsageSummary } from './meters.js';
import { emptyMeteredUsageSummary } from './meters.js';
import { mergeUsageSummary, tokenUsageTotalsFromRow } from './aggregates.js';
import { MODEL_TOKENS_METER } from './model-token-fact.js';
import type { TokenUsageTotals } from './model-token-fact.js';
import { utcDayKey } from './time-bucket.js';

/** Sum daily buckets whose business day falls inside the time window. */
export async function readUsageInWindow(
  db: MeteringDb,
  input: { organizationId: string; start: Date; end: Date },
): Promise<MeteredUsageSummary> {
  const startDay = utcDayKey(input.start.getTime());
  const endDay = utcDayKey(input.end.getTime() - 1);
  const rows = await db
    .select({
      meter: usageFactDaily.meter,
      usageUnits: sum(usageFactDaily.units),
    })
    .from(usageFactDaily)
    .where(
      and(
        eq(usageFactDaily.organizationId, input.organizationId),
        gte(usageFactDaily.day, startDay),
        lte(usageFactDaily.day, endDay),
      ),
    )
    .groupBy(usageFactDaily.meter);
  const summary = emptyMeteredUsageSummary();
  mergeUsageSummary(summary, rows);
  return summary;
}

/** Physical token-usage totals from daily rows within the window. */
export async function readModelTokenUsageInWindow(
  db: MeteringDb,
  input: { organizationId: string; start: Date; end: Date },
): Promise<TokenUsageTotals> {
  const startDay = utcDayKey(input.start.getTime());
  const endDay = utcDayKey(input.end.getTime() - 1);
  const rows = await db
    .select({
      total: sum(usageFactDaily.units),
      input: sum(usageFactDaily.inputTokens),
      cacheRead: sum(usageFactDaily.cacheReadInputTokens),
      cacheWrite: sum(usageFactDaily.cacheCreationInputTokens),
      output: sum(usageFactDaily.outputTokens),
      reasoning: sum(usageFactDaily.reasoningTokens),
    })
    .from(usageFactDaily)
    .where(
      and(
        eq(usageFactDaily.organizationId, input.organizationId),
        eq(usageFactDaily.meter, MODEL_TOKENS_METER),
        gte(usageFactDaily.day, startDay),
        lte(usageFactDaily.day, endDay),
      ),
    );
  return tokenUsageTotalsFromRow(rows[0]);
}

/** Sum one real-time period accumulator anchor. */
export async function readPeriodUsage(
  db: MeteringDb,
  { organizationId, periodStart }: UsagePeriodQuery,
): Promise<MeteredUsageSummary> {
  const rows = await db
    .select({
      meter: usageFactPeriod.meter,
      usageUnits: sum(usageFactPeriod.units),
    })
    .from(usageFactPeriod)
    .where(
      and(
        eq(usageFactPeriod.organizationId, organizationId),
        eq(usageFactPeriod.periodStart, periodStart),
      ),
    )
    .groupBy(usageFactPeriod.meter);
  const summary = emptyMeteredUsageSummary();
  mergeUsageSummary(summary, rows);
  return summary;
}

/**
 * Additive upsert sets. Token columns stay NULL for non-token categories; for
 * token buckets every existing/excluded value is non-NULL, so the CASE only
 * switches on the incoming row.
 */
export const dailyIncrementSet = {
  units: sql`"usage_fact_daily"."units" + excluded.units`,
  inputTokens: tokenIncrement('usage_fact_daily', 'input_tokens'),
  cacheReadInputTokens: tokenIncrement('usage_fact_daily', 'cache_read_input_tokens'),
  cacheCreationInputTokens: tokenIncrement('usage_fact_daily', 'cache_creation_input_tokens'),
  outputTokens: tokenIncrement('usage_fact_daily', 'output_tokens'),
  reasoningTokens: tokenIncrement('usage_fact_daily', 'reasoning_output_tokens'),
  updatedAt: sql`excluded.updated_at`,
};

export const periodIncrementSet = {
  units: sql`"usage_fact_period"."units" + excluded.units`,
  inputTokens: tokenIncrement('usage_fact_period', 'input_tokens'),
  cacheReadInputTokens: tokenIncrement('usage_fact_period', 'cache_read_input_tokens'),
  cacheCreationInputTokens: tokenIncrement('usage_fact_period', 'cache_creation_input_tokens'),
  outputTokens: tokenIncrement('usage_fact_period', 'output_tokens'),
  reasoningTokens: tokenIncrement('usage_fact_period', 'reasoning_output_tokens'),
  updatedAt: sql`excluded.updated_at`,
};

function tokenIncrement(tableName: string, column: string) {
  return sql`CASE WHEN excluded.${sql.raw(column)} IS NULL THEN NULL
    ELSE COALESCE("${sql.raw(tableName)}"."${sql.raw(column)}", 0) + excluded.${sql.raw(column)} END`;
}
