import { sql, type SQL } from 'drizzle-orm';
import { OTelLogRecordSchema, type OTelLogRecord } from '@provon/telemetry-schema';
import type { ListLogOptions, ListLogResult, LogStore } from '@provon/observability/log-store';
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
  DEDUPED_LOGS_TABLE,
  appendOnlyTelemetryCtes,
  dedupedLogsCte,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_LOGS_TABLE } from '../schema/table-names.js';
import { LOG_COLUMNS, telemetryLogRowsForBatch } from '../ingestion/row-projections.js';

export interface DuckDBLogStoreOptions {
  logsTable?: string;
  tableShape?: TelemetryTableShape;
  executor: TelemetryQueryExecutor;
}

interface LogRow {
  id: string;
  trace_id: string | null;
  span_id: string | null;
  time_ms: number;
  observed_time_ms: number | null;
  severity_text: string | null;
  scope_name: string | null;
  event_name: string | null;
  body_preview: string | null;
}

export class DuckDBLogStore implements LogStore {
  private readonly executor: TelemetryQueryExecutor;
  private readonly logsTableName: string;
  private readonly logsTable: SQL;
  private readonly tableShape: TelemetryTableShape;

  constructor(opts: DuckDBLogStoreOptions) {
    this.executor = opts.executor;
    this.tableShape = opts.tableShape ?? 'unique-key';
    this.logsTableName = opts.logsTable ?? DEFAULT_LOGS_TABLE;
    this.logsTable = duckDbIdentifier(this.logsTableName);
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  async appendLogs(
    projectId: string,
    logs: OTelLogRecord[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    if (logs.length === 0) return;
    const now = Date.now();
    const prepared = telemetryLogRowsForBatch(projectId, logs, now, options);
    await executeRequiredTelemetryTransaction(this.executor, 'appendLogs', async (executor) =>
      executeDuckDbInsertOrReplaceInChunks(
        async (query) => {
          await executor.execute(query);
        },
        this.logsTableName,
        LOG_COLUMNS,
        prepared,
      ),
    );
  }

  async listLogs(projectId: string, opts: ListLogOptions = {}): Promise<ListLogResult> {
    const logsTable = telemetryReadTable(this.tableShape, this.logsTable, DEDUPED_LOGS_TABLE);
    const limit = Math.max(1, clampLimit(opts.limit));
    const eventDateRange = opts.eventDate ?? eventDateRangeFromMs(opts.startMs, opts.endMs);
    const conditions: SQL[] = [sql`l.project_id = ${projectId}`];
    if (opts.startMs !== undefined) {
      conditions.push(sql`l.time_ms >= ${opts.startMs}`);
    }
    if (opts.endMs !== undefined) {
      conditions.push(sql`l.time_ms <= ${opts.endMs}`);
    }
    if (eventDateRange.startDate) {
      conditions.push(sql`l.event_date >= ${eventDateRange.startDate}`);
    }
    if (eventDateRange.endDate) {
      conditions.push(sql`l.event_date <= ${eventDateRange.endDate}`);
    }
    if (opts.traceId) {
      conditions.push(sql`l.trace_id = ${opts.traceId}`);
    }
    if (opts.eventName) {
      conditions.push(sql`l.event_name = ${opts.eventName}`);
    }
    if (opts.ids && opts.ids.length > 0) {
      conditions.push(
        sql`l.id IN (${sql.join(
          opts.ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    }
    const cursorCondition = logListCursorCondition(opts.cursor);
    if (cursorCondition) conditions.push(cursorCondition);

    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedLogsCte({
          table: this.logsTable,
          projectId: projectId,
          eventDateRange,
        }),
      ]),
    );
    const { rows } = await this.exec<LogRow>(sql`
      ${ctes}
      SELECT l.id, l.trace_id, l.span_id, l.time_ms, l.observed_time_ms, l.severity_text,
             l.scope_name, l.event_name, l.body_preview
      FROM ${logsTable} AS l
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY l.time_ms ASC, l.id ASC
      LIMIT ${limit + 1}
    `);
    return pagedLogs(rows, limit);
  }

  async countLogs(projectId: string): Promise<number> {
    const logsTable = telemetryReadTable(this.tableShape, this.logsTable, DEDUPED_LOGS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedLogsCte({ table: this.logsTable, projectId: projectId }),
      ]),
    );
    const { rows } = await this.exec<{ n: number | string }>(sql`
      ${ctes}
      SELECT count(*) AS n FROM ${logsTable} WHERE project_id = ${projectId}
    `);
    return Number(rows[0]?.n ?? 0);
  }

  async clearLogs(projectId: string): Promise<void> {
    await executeRequiredTelemetryTransaction(this.executor, 'clearLogs', async (executor) => {
      await executor.execute(
        compileSqlObject(sql`DELETE FROM ${this.logsTable} WHERE project_id = ${projectId}`),
      );
    });
  }
}

export function createDuckDBLogStore(opts: DuckDBLogStoreOptions): LogStore {
  return new DuckDBLogStore(opts);
}

function logFromRow(row: LogRow): OTelLogRecord {
  return OTelLogRecordSchema.parse({
    trace_id: nullableString(row.trace_id),
    span_id: nullableString(row.span_id),
    time_ms: Number(row.time_ms),
    observed_time_ms: nullableNumber(row.observed_time_ms),
    severity_text: nullableString(row.severity_text),
    scope_name: nullableString(row.scope_name),
    event_name: nullableString(row.event_name),
    attributes: {},
    resource_attributes: {},
    body: nullableString(row.body_preview),
    gen_ai_event: null,
  });
}

function logListCursorCondition(cursor: ListLogOptions['cursor']): SQL | null {
  if (!cursor || !Number.isFinite(cursor.timeMs) || cursor.id.trim() === '') return null;
  const timeMs = Math.floor(cursor.timeMs);
  const id = cursor.id.trim();
  return sql`(l.time_ms > ${timeMs} OR (l.time_ms = ${timeMs} AND l.id > ${id}))`;
}

function pagedLogs(rows: LogRow[], limit: number): ListLogResult {
  const pageRows = rows.slice(0, limit);
  const lastRow = pageRows.at(-1);
  return {
    logs: pageRows.map(logFromRow),
    pagination: {
      limit,
      nextCursor:
        rows.length > limit && lastRow
          ? { timeMs: Number(lastRow.time_ms), id: String(lastRow.id) }
          : null,
    },
  };
}
