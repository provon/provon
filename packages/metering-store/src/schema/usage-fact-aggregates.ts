import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import type { UsageMeter } from '../usage/meters.js';
import { MODEL_TOKENS_METER } from '../usage/model-token-fact.js';

/**
 * Aggregated usage measures shared by the daily and period tables. Token
 * columns are NOT NULL only for `model_tokens` rows, where the five columns
 * sum to `units`; every other meter keeps them NULL. The same CHECK is
 * declared on both tables because sums preserve the per-fact invariant.
 */
const METER_CHECK_SQL = sql`meter in ('gateway_requests', 'telemetry_records', 'diagnosis_runs', 'model_tokens', 'storage_byte_days')`;

function tokenUsageCheck(
  tableName: string,
  columns: {
    meter: SQLiteColumn;
    units: SQLiteColumn;
    inputTokens: SQLiteColumn;
    cacheReadInputTokens: SQLiteColumn;
    cacheCreationInputTokens: SQLiteColumn;
    outputTokens: SQLiteColumn;
    reasoningTokens: SQLiteColumn;
  },
) {
  return check(
    `${tableName}_token_usage_check`,
    sql`(${columns.meter} = '${sql.raw(MODEL_TOKENS_METER)}'
      AND ${columns.inputTokens} IS NOT NULL AND ${columns.inputTokens} >= 0
      AND ${columns.cacheReadInputTokens} IS NOT NULL AND ${columns.cacheReadInputTokens} >= 0
      AND ${columns.cacheCreationInputTokens} IS NOT NULL AND ${columns.cacheCreationInputTokens} >= 0
      AND ${columns.outputTokens} IS NOT NULL AND ${columns.outputTokens} >= 0
      AND ${columns.reasoningTokens} IS NOT NULL AND ${columns.reasoningTokens} >= 0
      AND ${columns.inputTokens} + ${columns.cacheReadInputTokens} + ${columns.cacheCreationInputTokens}
        + ${columns.outputTokens} + ${columns.reasoningTokens} = ${columns.units})
      OR (${columns.meter} <> '${sql.raw(MODEL_TOKENS_METER)}'
        AND ${columns.inputTokens} IS NULL
        AND ${columns.cacheReadInputTokens} IS NULL
        AND ${columns.cacheCreationInputTokens} IS NULL
        AND ${columns.outputTokens} IS NULL
        AND ${columns.reasoningTokens} IS NULL)`,
  );
}

/**
 * One row per organization, project, meter and UTC day. The metering
 * database stores aggregates only; per-record usage facts live in the
 * telemetry warehouse (Iceberg on Cloudflare, DuckDB on Node).
 */
export const usageFactDaily = sqliteTable(
  'usage_fact_daily',
  {
    organizationId: text('organization_id').notNull(),
    projectId: text('project_id').notNull(),
    meter: text('meter').$type<UsageMeter>().notNull(),
    /** UTC day key, `yyyy-MM-dd`, derived from the fact's business time. */
    day: text('day').notNull(),
    units: integer('units').notNull(),
    inputTokens: integer('input_tokens'),
    cacheReadInputTokens: integer('cache_read_input_tokens'),
    cacheCreationInputTokens: integer('cache_creation_input_tokens'),
    outputTokens: integer('output_tokens'),
    reasoningTokens: integer('reasoning_output_tokens'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    dailyUnique: uniqueIndex('usage_fact_daily_unique').on(
      table.organizationId,
      table.projectId,
      table.meter,
      table.day,
    ),
    organizationDayIdx: index('idx_usage_fact_daily_org_day').on(table.organizationId, table.day),
    meterCheck: check('usage_fact_daily_meter_check', METER_CHECK_SQL),
    unitsCheck: check('usage_fact_daily_units_check', sql`${table.units} > 0`),
    tokenUsageCheck: tokenUsageCheck('usage_fact_daily', table),
  }),
);

/**
 * One row per organization, project, meter and billing period anchor.
 * The current-period row is the real-time consumption accumulator read for
 * quota checks; closed-period rows stay as monthly history. OSS deployments
 * anchor at the UTC natural month; commercial deployments pass their own
 * cycle anchor.
 */
export const usageFactPeriod = sqliteTable(
  'usage_fact_period',
  {
    organizationId: text('organization_id').notNull(),
    projectId: text('project_id').notNull(),
    meter: text('meter').$type<UsageMeter>().notNull(),
    /** Period anchor in epoch milliseconds (UTC natural month or cycle anchor). */
    periodStart: integer('period_start').notNull(),
    units: integer('units').notNull(),
    inputTokens: integer('input_tokens'),
    cacheReadInputTokens: integer('cache_read_input_tokens'),
    cacheCreationInputTokens: integer('cache_creation_input_tokens'),
    outputTokens: integer('output_tokens'),
    reasoningTokens: integer('reasoning_output_tokens'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    periodUnique: uniqueIndex('usage_fact_period_unique').on(
      table.organizationId,
      table.projectId,
      table.meter,
      table.periodStart,
    ),
    organizationPeriodIdx: index('idx_usage_fact_period_org_start').on(
      table.organizationId,
      table.periodStart,
    ),
    meterCheck: check('usage_fact_period_meter_check', METER_CHECK_SQL),
    unitsCheck: check('usage_fact_period_units_check', sql`${table.units} > 0`),
    tokenUsageCheck: tokenUsageCheck('usage_fact_period', table),
  }),
);
