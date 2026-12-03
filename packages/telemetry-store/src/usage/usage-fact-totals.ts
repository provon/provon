import { sql, type SQL } from 'drizzle-orm';
import { assertEventDateString, eventDateFromMs } from '@provon/observability/event-date';
import { duckDbIdentifier } from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';

/** One (organization, project, meter, day) raw-fact total used to rebuild aggregates. */
export interface RawUsageFactDailyTotals {
  readonly organizationId: string;
  readonly projectId: string;
  readonly meter: string;
  readonly day: string;
  readonly units: number;
  readonly inputTokens: number | null;
  readonly cacheReadInputTokens: number | null;
  readonly cacheCreationInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
}

export interface RawUsageFactTotalsQuery {
  readonly organizationId?: string;
  /** Inclusive UTC day key. */
  readonly startDay?: string;
  /** Inclusive UTC day key. */
  readonly endDay?: string;
}

interface TotalsRow {
  organization_id: string;
  project_id: string;
  meter: string;
  day_start_ms: number | bigint | string;
  units: number | bigint | string | null;
  input_tokens: number | bigint | string | null;
  cache_read_input_tokens: number | bigint | string | null;
  cache_creation_input_tokens: number | bigint | string | null;
  output_tokens: number | bigint | string | null;
  reasoning_output_tokens: number | bigint | string | null;
}

const DAY_MILLIS = 86_400_000;

/**
 * Group raw usage facts by UTC business day derived from `occurred_at`. Shared
 * by the on-demand aggregate rebuild for both DuckDB and the Basin SQL dialect;
 * the day bucket is `occurred_at - (occurred_at % 86400000)` so neither engine
 * needs a date function.
 */
export async function queryRawUsageFactDailyTotals(
  executor: TelemetryQueryExecutor,
  usageFactsTable: string,
  query: RawUsageFactTotalsQuery = {},
): Promise<RawUsageFactDailyTotals[]> {
  const conditions: SQL[] = [];
  if (query.organizationId) {
    conditions.push(sql`organization_id = ${query.organizationId}`);
  }
  if (query.startDay) {
    conditions.push(sql`occurred_at >= ${utcDayStartMs(query.startDay)}`);
  }
  if (query.endDay) {
    conditions.push(sql`occurred_at < ${utcDayStartMs(query.endDay) + DAY_MILLIS}`);
  }
  const where = conditions.length ? sql` WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

  const compiled = compileSqlObject(sql`
    SELECT organization_id,
           project_id,
           meter,
           occurred_at - (occurred_at % ${sql.raw(String(DAY_MILLIS))}) AS day_start_ms,
           SUM(units) AS units,
           SUM(input_tokens) AS input_tokens,
           SUM(cache_read_input_tokens) AS cache_read_input_tokens,
           SUM(cache_creation_input_tokens) AS cache_creation_input_tokens,
           SUM(output_tokens) AS output_tokens,
           SUM(reasoning_output_tokens) AS reasoning_output_tokens
    FROM ${duckDbIdentifier(usageFactsTable)}
    ${where}
    GROUP BY organization_id, project_id, meter, occurred_at - (occurred_at % ${sql.raw(String(DAY_MILLIS))})
    ORDER BY day_start_ms ASC
  `);
  const { rows } = await executor.execute<TotalsRow>(compiled);
  return rows.map((row) => ({
    organizationId: row.organization_id,
    projectId: row.project_id,
    meter: row.meter,
    day: eventDateFromMs(toNumber(row.day_start_ms)),
    units: toNumber(row.units),
    inputTokens: nullableNumber(row.input_tokens),
    cacheReadInputTokens: nullableNumber(row.cache_read_input_tokens),
    cacheCreationInputTokens: nullableNumber(row.cache_creation_input_tokens),
    outputTokens: nullableNumber(row.output_tokens),
    reasoningTokens: nullableNumber(row.reasoning_output_tokens),
  }));
}

/** First millisecond of a UTC `yyyy-MM-dd` day. */
function utcDayStartMs(day: string): number {
  return Date.parse(`${assertEventDateString(day)}T00:00:00.000Z`);
}

function nullableNumber(value: number | bigint | string | null): number | null {
  if (value === null || value === undefined) return null;
  return toNumber(value);
}

function toNumber(value: number | bigint | string | null | undefined): number {
  return Number(value ?? 0);
}
