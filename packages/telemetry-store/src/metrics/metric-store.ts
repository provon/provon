import { sql, type SQL } from 'drizzle-orm';
import type { OTelMetricPoint } from '@provon/telemetry-schema';
import type {
  ListMetricOptions,
  ListMetricResult,
  MetricReadModel,
  MetricStore,
} from '@provon/observability/metric-store';
import type { TelemetryAppendOptions } from '@provon/observability/telemetry-append';
import {
  clampLimit,
  duckDbIdentifier,
  eventDateRangeFromMs,
  executeDuckDbInsertOrReplaceInChunks,
  nullableNumber,
  nullableString,
} from '../duckdb/sql.js';
import {
  compileSqlObject,
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
} from '../sql/query-executor.js';
import {
  DEDUPED_METRICS_TABLE,
  appendOnlyTelemetryCtes,
  dedupedMetricsCte,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_METRICS_TABLE } from '../schema/table-names.js';
import { METRIC_COLUMNS, telemetryMetricRowsForBatch } from '../ingestion/row-projections.js';

export interface DuckDBMetricStoreOptions {
  metricsTable?: string;
  tableShape?: TelemetryTableShape;
  executor: TelemetryQueryExecutor;
}

interface MetricRow {
  id: string;
  metric_name: string;
  description: string | null;
  unit: string | null;
  type: string;
  start_time_ms: number | null;
  time_ms: number;
  scope_name: string | null;
  value: number | null;
  count: number | bigint | string | null;
  sum: number | null;
  min: number | null;
  max: number | null;
}

export class DuckDBMetricStore implements MetricStore {
  private readonly executor: TelemetryQueryExecutor;
  private readonly metricsTableName: string;
  private readonly metricsTable: SQL;
  private readonly tableShape: TelemetryTableShape;

  constructor(opts: DuckDBMetricStoreOptions) {
    this.executor = opts.executor;
    this.tableShape = opts.tableShape ?? 'unique-key';
    this.metricsTableName = opts.metricsTable ?? DEFAULT_METRICS_TABLE;
    this.metricsTable = duckDbIdentifier(this.metricsTableName);
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  async appendMetrics(
    projectId: string,
    metrics: OTelMetricPoint[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    if (metrics.length === 0) return;
    const now = Date.now();
    const prepared = telemetryMetricRowsForBatch(projectId, metrics, now, options);
    await executeRequiredTelemetryTransaction(this.executor, 'appendMetrics', async (executor) =>
      executeDuckDbInsertOrReplaceInChunks(
        async (query) => {
          await executor.execute(query);
        },
        this.metricsTableName,
        METRIC_COLUMNS,
        prepared,
      ),
    );
  }

  async listMetrics(projectId: string, opts: ListMetricOptions = {}): Promise<ListMetricResult> {
    const metricsTable = telemetryReadTable(
      this.tableShape,
      this.metricsTable,
      DEDUPED_METRICS_TABLE,
    );
    const limit = Math.max(1, clampLimit(opts.limit));
    const eventDateRange = opts.eventDate ?? eventDateRangeFromMs(opts.startMs, opts.endMs);
    const conditions: SQL[] = [sql`m.project_id = ${projectId}`];
    if (opts.startMs !== undefined) {
      conditions.push(sql`m.time_ms >= ${opts.startMs}`);
    }
    if (opts.endMs !== undefined) {
      conditions.push(sql`m.time_ms <= ${opts.endMs}`);
    }
    if (eventDateRange.startDate) {
      conditions.push(sql`m.event_date >= ${eventDateRange.startDate}`);
    }
    if (eventDateRange.endDate) {
      conditions.push(sql`m.event_date <= ${eventDateRange.endDate}`);
    }
    if (opts.metricNames && opts.metricNames.length > 0) {
      conditions.push(
        sql`m.metric_name IN (${sql.join(
          opts.metricNames.map((name) => sql`${name}`),
          sql`, `,
        )})`,
      );
    }
    const cursorCondition = metricListCursorCondition(opts.cursor);
    if (cursorCondition) conditions.push(cursorCondition);

    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedMetricsCte({
          table: this.metricsTable,
          projectId: projectId,
          eventDateRange,
        }),
      ]),
    );
    const { rows } = await this.exec<MetricRow>(sql`
      ${ctes}
      SELECT m.id, m.metric_name, m.description, m.unit, m.type, m.start_time_ms, m.time_ms,
             m.scope_name, m.value, m.count, m.sum, m.min, m.max
      FROM ${metricsTable} AS m
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY m.time_ms ASC, m.metric_name ASC, m.id ASC
      LIMIT ${limit + 1}
    `);
    return pagedMetrics(rows, limit);
  }

  async countMetrics(projectId: string): Promise<number> {
    const metricsTable = telemetryReadTable(
      this.tableShape,
      this.metricsTable,
      DEDUPED_METRICS_TABLE,
    );
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedMetricsCte({ table: this.metricsTable, projectId: projectId }),
      ]),
    );
    const { rows } = await this.exec<{ n: number | string }>(sql`
      ${ctes}
      SELECT count(*) AS n FROM ${metricsTable} WHERE project_id = ${projectId}
    `);
    return Number(rows[0]?.n ?? 0);
  }

  async clearMetrics(projectId: string): Promise<void> {
    await executeRequiredTelemetryTransaction(this.executor, 'clearMetrics', async (executor) => {
      await executor.execute(
        compileSqlObject(sql`DELETE FROM ${this.metricsTable} WHERE project_id = ${projectId}`),
      );
    });
  }
}

export function createDuckDBMetricStore(opts: DuckDBMetricStoreOptions): MetricStore {
  return new DuckDBMetricStore(opts);
}

function metricFromRow(row: MetricRow): MetricReadModel {
  return {
    metric_name: String(row.metric_name),
    description: nullableString(row.description),
    unit: nullableString(row.unit),
    type: metricType(row.type),
    start_time_ms: nullableNumber(row.start_time_ms),
    time_ms: Number(row.time_ms),
    scope_name: nullableString(row.scope_name),
    value: nullableNumber(row.value),
    count: nullableMetricCount(row.count),
    sum: nullableNumber(row.sum),
    min: nullableNumber(row.min),
    max: nullableNumber(row.max),
  };
}

function metricType(value: string): OTelMetricPoint['type'] {
  switch (value) {
    case 'gauge':
    case 'sum':
    case 'histogram':
    case 'exponential_histogram':
    case 'summary':
      return value;
    default:
      throw new Error(`unsupported metric type: ${value}`);
  }
}

function nullableMetricCount(value: MetricRow['count']): number | string | null {
  if (value === null || value === '') return null;
  const parsed =
    typeof value === 'bigint'
      ? value
      : typeof value === 'number' && Number.isSafeInteger(value)
        ? BigInt(value)
        : typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)
          ? BigInt(value)
          : null;
  if (parsed === null || parsed < 0n || parsed > (1n << 63n) - 1n) {
    throw new Error(`invalid persisted metric count: ${String(value)}`);
  }
  const number = Number(parsed);
  return Number.isSafeInteger(number) ? number : parsed.toString();
}

function metricListCursorCondition(cursor: ListMetricOptions['cursor']): SQL | null {
  if (
    !cursor ||
    !Number.isFinite(cursor.timeMs) ||
    cursor.metricName.trim() === '' ||
    cursor.id.trim() === ''
  ) {
    return null;
  }
  const timeMs = Math.floor(cursor.timeMs);
  const metricName = cursor.metricName.trim();
  const id = cursor.id.trim();
  return sql`(m.time_ms > ${timeMs} OR (m.time_ms = ${timeMs} AND (m.metric_name > ${metricName} OR (m.metric_name = ${metricName} AND m.id > ${id}))))`;
}

function pagedMetrics(rows: MetricRow[], limit: number): ListMetricResult {
  const pageRows = rows.slice(0, limit);
  const lastRow = pageRows.at(-1);
  return {
    metrics: pageRows.map(metricFromRow),
    pagination: {
      limit,
      nextCursor:
        rows.length > limit && lastRow
          ? {
              timeMs: Number(lastRow.time_ms),
              metricName: String(lastRow.metric_name),
              id: String(lastRow.id),
            }
          : null,
    },
  };
}
