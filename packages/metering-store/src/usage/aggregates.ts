import type { UsageMeter, MeteredUsageSummary } from './meters.js';
import { USAGE_METERS } from './meters.js';
import {
  assertTokenUsage,
  emptyTokenUsageTotals,
  TOKEN_USAGE_FIELDS,
  MODEL_TOKENS_METER,
  type TokenUsageTotals,
} from './model-token-fact.js';
import type { MeteredUsageFactInput, RebuildDailyBucket } from './ledger.js';
import { utcDayKey, utcMonthStart } from './time-bucket.js';

/** The seven additive measure columns shared by daily and period rows. */
export interface UsageMeasures {
  readonly units: number;
  readonly inputTokens: number | null;
  readonly cacheReadInputTokens: number | null;
  readonly cacheCreationInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
}

export interface DailyUsageAggregateRow extends UsageMeasures {
  readonly organizationId: string;
  readonly projectId: string;
  readonly meter: UsageMeter;
  readonly day: string;
  readonly updatedAt: number;
}

export interface PeriodUsageAggregateRow extends UsageMeasures {
  readonly organizationId: string;
  readonly projectId: string;
  readonly meter: UsageMeter;
  readonly periodStart: number;
  readonly updatedAt: number;
}

export interface PreparedUsageAggregates {
  readonly organizationId: string;
  readonly daily: DailyUsageAggregateRow[];
  readonly period: PeriodUsageAggregateRow[];
}

/** Drizzle grouped-SUM projection used by the meter summary queries. */
export interface UsageAggregateRow {
  readonly meter: UsageMeter;
  readonly usageUnits: number | string | bigint | null;
}

/** Column-aligned SUM projection for the token-usage totals query. */
export type TokenUsageAggregateRow = {
  readonly [K in keyof TokenUsageTotals]: number | string | bigint | null;
};

interface MutableMeasures {
  units: number;
  inputTokens: number | null;
  cacheReadInputTokens: number | null;
  cacheCreationInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
}

interface DailyBucket extends MutableMeasures {
  organizationId: string;
  projectId: string;
  meter: UsageMeter;
  day: string;
  updatedAt: number;
}

interface PeriodBucket extends MutableMeasures {
  organizationId: string;
  projectId: string;
  meter: UsageMeter;
  periodStart: number;
  updatedAt: number;
}

/**
 * Validate facts and pre-aggregate them into daily buckets (UTC business day
 * of `occurredAt`) and period buckets (explicit anchor or UTC natural month).
 * Token columns are summed for `model_tokens` and stay NULL for every other
 * meter, so bucket rows satisfy the tables' token CHECK after SUM.
 */
export function prepareUsageAggregates(
  facts: readonly MeteredUsageFactInput[],
  now: number,
  periodStartOverride?: number,
): PreparedUsageAggregates {
  if (facts.length === 0) throw new Error('Cannot aggregate an empty usage fact set');
  const organizationId = facts[0]!.organizationId;
  const daily = new Map<string, DailyBucket>();
  const period = new Map<string, PeriodBucket>();

  for (const fact of facts) {
    if (fact.organizationId !== organizationId) {
      throw new Error('A usage fact commit must belong to one organization');
    }
    const units = positiveSafeInteger(fact.usageUnits, 'Metered usage units');
    const occurredAt = nonNegativeSafeInteger(fact.occurredAt, 'Metered usage timestamp');
    const measures = factMeasures(fact, units);
    const periodStart = periodStartOverride ?? utcMonthStart(occurredAt);
    addDaily(
      daily,
      organizationId,
      fact.projectId,
      fact.meter,
      utcDayKey(occurredAt),
      measures,
      now,
    );
    addPeriod(period, organizationId, fact.projectId, fact.meter, periodStart, measures, now);
  }

  return { organizationId, daily: [...daily.values()], period: [...period.values()] };
}

function factMeasures(fact: MeteredUsageFactInput, units: number): MutableMeasures {
  if (fact.meter === MODEL_TOKENS_METER) {
    const tokenUsage = assertTokenUsage(fact.tokenUsage, units);
    return {
      units,
      inputTokens: tokenUsage.input,
      cacheReadInputTokens: tokenUsage.cacheRead,
      cacheCreationInputTokens: tokenUsage.cacheWrite,
      outputTokens: tokenUsage.output,
      reasoningTokens: tokenUsage.reasoning,
    };
  }
  return {
    units,
    inputTokens: null,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
  };
}

function addDaily(
  buckets: Map<string, DailyBucket>,
  organizationId: string,
  projectId: string,
  meter: UsageMeter,
  day: string,
  measures: MutableMeasures,
  now: number,
): void {
  const key = [organizationId, projectId, meter, day].join(' ');
  const existing = buckets.get(key);
  if (existing) {
    mergeMeasures(existing, measures);
    existing.updatedAt = now;
    return;
  }
  buckets.set(key, {
    organizationId,
    projectId,
    meter,
    day,
    ...cloneMeasures(measures),
    updatedAt: now,
  });
}

function addPeriod(
  buckets: Map<string, PeriodBucket>,
  organizationId: string,
  projectId: string,
  meter: UsageMeter,
  periodStart: number,
  measures: MutableMeasures,
  now: number,
): void {
  const key = [organizationId, projectId, meter, periodStart].join(' ');
  const existing = buckets.get(key);
  if (existing) {
    mergeMeasures(existing, measures);
    existing.updatedAt = now;
    return;
  }
  buckets.set(key, {
    organizationId,
    projectId,
    meter,
    periodStart,
    ...cloneMeasures(measures),
    updatedAt: now,
  });
}

const TOKEN_COLUMNS = [
  'inputTokens',
  'cacheReadInputTokens',
  'cacheCreationInputTokens',
  'outputTokens',
  'reasoningTokens',
] as const;

function mergeMeasures(target: MutableMeasures, increment: MutableMeasures): void {
  target.units += increment.units;
  for (const column of TOKEN_COLUMNS) {
    const right = increment[column];
    if (right === null) {
      target[column] = null;
    } else {
      target[column] = (target[column] ?? 0) + right;
    }
  }
}

function cloneMeasures(measures: MutableMeasures): MutableMeasures {
  return {
    units: measures.units,
    inputTokens: measures.inputTokens,
    cacheReadInputTokens: measures.cacheReadInputTokens,
    cacheCreationInputTokens: measures.cacheCreationInputTokens,
    outputTokens: measures.outputTokens,
    reasoningTokens: measures.reasoningTokens,
  };
}

export function mergeUsageSummary(
  summary: MeteredUsageSummary,
  rows: readonly UsageAggregateRow[],
): void {
  for (const row of rows) {
    summary.usageByMeter[row.meter] += normalizeAggregateUnits(row.usageUnits);
  }
}

/** Normalize a zero-row SQL SUM projection (all NULLs) to zeroed usage totals. */
export function tokenUsageTotalsFromRow(row: TokenUsageAggregateRow | undefined): TokenUsageTotals {
  const totals = emptyTokenUsageTotals();
  if (!row) return totals;
  for (const key of ['total', ...TOKEN_USAGE_FIELDS] as const) {
    totals[key] += normalizeAggregateUnits(row[key]);
  }
  return totals;
}

export function normalizeAggregateUnits(value: number | string | bigint | null): number {
  if (typeof value === 'bigint') return Number(value);
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function positiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return value;
}

export function nonNegativeSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Project authoritative raw daily totals into replaceable daily/period rows.
 * Unlike {@link prepareUsageAggregates} (which increments), every output row is
 * the recomputed total for one bucket; the ledger deletes covered rows before
 * inserting these. All buckets roll up to the single supplied period anchor.
 */
export function buildRebuildAggregates(
  organizationId: string,
  periodStart: number,
  startDay: string,
  endDay: string,
  buckets: readonly RebuildDailyBucket[],
  now: number,
): PreparedUsageAggregates {
  if (startDay > endDay) throw new Error('Rebuild startDay must be on or before endDay');
  const daily: DailyUsageAggregateRow[] = [];
  const period = new Map<string, PeriodBucket>();

  for (const bucket of buckets) {
    if (!USAGE_METERS.includes(bucket.meter)) {
      throw new Error(`Unknown usage fact meter: ${String(bucket.meter)}`);
    }
    if (bucket.day < startDay || bucket.day > endDay) {
      throw new Error(`Rebuild bucket day ${bucket.day} is outside ${startDay}..${endDay}`);
    }
    const measures = rebuildMeasures(bucket);
    daily.push({
      organizationId,
      projectId: bucket.projectId,
      meter: bucket.meter,
      day: bucket.day,
      ...cloneMeasures(measures),
      updatedAt: now,
    });
    addPeriod(period, organizationId, bucket.projectId, bucket.meter, periodStart, measures, now);
  }

  return { organizationId, daily, period: [...period.values()] };
}

function rebuildMeasures(bucket: RebuildDailyBucket): MutableMeasures {
  const units = nonNegativeSafeInteger(bucket.units, 'Rebuild usage units');
  const measures: MutableMeasures = {
    units,
    inputTokens: bucket.inputTokens,
    cacheReadInputTokens: bucket.cacheReadInputTokens,
    cacheCreationInputTokens: bucket.cacheCreationInputTokens,
    outputTokens: bucket.outputTokens,
    reasoningTokens: bucket.reasoningTokens,
  };
  if (bucket.meter === MODEL_TOKENS_METER) {
    for (const column of TOKEN_COLUMNS) {
      const value = measures[column];
      if (value === null || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(`Rebuild model_tokens bucket for ${bucket.day} has invalid token measures`);
      }
    }
    const tokenSum = TOKEN_COLUMNS.reduce((sum, column) => sum + (measures[column] ?? 0), 0);
    if (tokenSum !== units) {
      throw new Error(`Rebuild model_tokens bucket for ${bucket.day} token sum must equal units`);
    }
    return measures;
  }
  for (const column of TOKEN_COLUMNS) {
    if (measures[column] !== null) {
      throw new Error(
        `Rebuild ${bucket.meter} bucket for ${bucket.day} must have null token measures`,
      );
    }
  }
  return measures;
}
