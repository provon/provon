import { sql, type SQL } from 'drizzle-orm';
import type { OTelSpan } from '@provon/telemetry-schema';
import type {
  BudgetedSpanResult,
  BudgetedTraceReadOptions,
  PreparedSpanWrite,
  TraceStore,
  SpanListCursor,
  SpanListOptions,
  SpanListResult,
  TraceOverview,
  TraceOverviewOptions,
  TraceReadOptions,
  TraceSpanKey,
  TraceSpanListOptions,
} from '@provon/observability/trace/store';
import type { TraceRangeBounds } from '@provon/observability/trace-summary/query-service';
import { CHECK_ANALYSIS_SCOPE } from './analysis-scope.js';
import {
  clampLimit,
  duckDbIdentifier,
  eventDateRangeFromMs,
  executeDuckDbInsertOrReplaceInChunks,
  normalizeEventDate,
  nullableNumber,
  nullableString,
  type EventDateRange,
} from '../duckdb/sql.js';
import {
  compileSqlObject,
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
} from '../sql/query-executor.js';
import {
  DEDUPED_TRACE_SUMMARIES_TABLE,
  DEDUPED_SPANS_TABLE,
  appendOnlyDedupeCte,
  appendOnlyTelemetryCtes,
  dedupedSpansCte,
  dedupedTraceSummariesCte,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { SPAN_STORAGE_COLUMNS } from './span-projection.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../schema/table-names.js';
import { DuckDBTraceSummaryMaterializer } from './duckdb-trace-summary-materializer.js';
import { telemetrySpanRow } from '../ingestion/row-projections.js';
import {
  decodeTraceSpanCursor,
  normalizeTraceSpanLimit,
  spanFromOutlineRow,
  spanFromProjectionRow,
  spanFromRow,
  traceOverviewSummaryFromRows,
  traceOverviewSummaryFromSummaryRow,
  traceSpanCursorFromRows,
  traceSpanSummariesFromRows,
  type SpanOutlineRow,
  type SpanProjectionListRow,
  type SpanRow,
  type TraceOverviewAggregateRow,
  type TraceIoPreviewAnchor,
  type TraceSpanProjectionRow,
  type TraceSummaryRow,
} from './trace-read-model.js';
import { traceIoAnchorRanks, traceIoAnchorRollups } from './trace-summary-selection-sql.js';

export interface DuckDBTraceStoreOptions {
  table?: string;
  traceSummariesTable?: string;
  tableShape?: TelemetryTableShape;
  executor: TelemetryQueryExecutor;
}

type NullableRow<T> = { [K in keyof T]: T[K] | null };

interface JoinedTraceSummaryRow {
  summary_trace_id: string;
  summary_event_date: string | null;
  summary_root_span_id: string | null;
  summary_root_span_name: string | null;
  summary_started_at: number | string;
  summary_finished_at: number | string | null;
  summary_duration_ms: number | string | null;
  summary_span_count: number | string;
  summary_error_span_count: number | string;
  summary_total_cost_usd: number | string | null;
  summary_environments: unknown;
  summary_types: unknown;
  summary_models: unknown;
  summary_providers: unknown;
  summary_user_id: string | null;
  summary_conversation_id: string | null;
  summary_input_preview: string | null;
  summary_output_preview: string | null;
}

type AppendOnlyTraceOverviewRow = JoinedTraceSummaryRow & NullableRow<TraceSpanProjectionRow>;

interface RootSpanRow {
  trace_id: unknown;
  root_span_id: unknown;
}

export class DuckDBTraceStore implements TraceStore {
  private readonly executor: TelemetryQueryExecutor;
  private readonly tableName: string;
  private readonly table: SQL;
  private readonly traceSummariesTableName: string;
  private readonly traceSummariesTable: SQL;
  private readonly traceSummaryMaterializer: DuckDBTraceSummaryMaterializer;
  private readonly tableShape: TelemetryTableShape;

  constructor(opts: DuckDBTraceStoreOptions) {
    this.executor = opts.executor;
    this.tableShape = opts.tableShape ?? 'unique-key';
    this.tableName = opts.table ?? DEFAULT_SPANS_TABLE;
    this.table = duckDbIdentifier(this.tableName);
    this.traceSummariesTableName = opts.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE;
    this.traceSummariesTable = duckDbIdentifier(this.traceSummariesTableName);
    this.traceSummaryMaterializer = new DuckDBTraceSummaryMaterializer({
      executor: opts.executor,
      spansTable: this.tableName,
      traceSummariesTable: this.traceSummariesTableName,
    });
  }

  private exec<T = Record<string, unknown>>(
    query: SQL,
    options?: TraceReadOptions,
  ): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query), options);
  }

  async appendSpans(projectId: string, spans: PreparedSpanWrite[]): Promise<void> {
    if (spans.length === 0) return;
    const now = Date.now();
    // Media externalization is an ingest/writer responsibility. This store
    // persists the prepared PreparedSpanWrite payloads without requiring BlobStore.
    const rows = spans.map((span) => telemetrySpanRow(projectId, span, now));
    await executeRequiredTelemetryTransaction(this.executor, 'appendSpans', async (executor) => {
      await executeDuckDbInsertOrReplaceInChunks(
        async (query) => {
          await executor.execute(query);
        },
        this.tableName,
        SPAN_STORAGE_COLUMNS,
        rows,
      );
    });
  }

  async materializeSummariesForTraceIds(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<void> {
    await this.traceSummaryMaterializer.materializeSummariesForTraceIds(projectId, traceIds);
  }

  async listTraceSpans(projectId: string, traceId: string): Promise<OTelSpan[]> {
    if (this.tableShape === 'append-only') {
      return this.listAppendOnlyTraceSpans(projectId, traceId);
    }
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    const { rows } = await this.exec<SpanRow>(sql`
      ${ctes}
      SELECT ${fullSpanColumns(sql`s`)}
      FROM ${sourceTable} AS s
      WHERE s.project_id = ${projectId}
        AND s.trace_id = ${traceId}
      ORDER BY s.start_ms ASC, s.span_id ASC
    `);
    return rows.map(spanFromRow);
  }

  async listTraceSpansForTraceIds(
    projectId: string,
    traceIds: readonly string[],
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult> {
    const normalizedTraceIds = [
      ...new Set(traceIds.map((traceId) => traceId.trim()).filter(Boolean)),
    ];
    if (normalizedTraceIds.length === 0) return { spans: [], truncated: false };

    // Fetch one past the budget so truncation is detected by the query rather
    // than by measuring the result after it has already been materialized.
    const maxSpans = Math.max(0, Math.floor(opts.budget.maxSpans));
    if (maxSpans === 0) return { spans: [], truncated: true };
    const fetchLimit = sql`LIMIT ${maxSpans + 1}`;
    const priorityTraceId = opts.priorityTraceId?.trim();
    const spanOrder = priorityTraceId
      ? sql`ORDER BY CASE WHEN s.trace_id = ${priorityTraceId} THEN 0 ELSE 1 END, s.trace_id ASC, s.start_ms ASC, s.span_id ASC`
      : sql`ORDER BY s.trace_id ASC, s.start_ms ASC, s.span_id ASC`;
    const traceIdFilter = sql`IN (${sql.join(
      normalizedTraceIds.map((traceId) => sql`${traceId}`),
      sql`, `,
    )})`;
    const eventDateRange = opts.range
      ? eventDateRangeFromMs(opts.range.startMs, opts.range.endMs)
      : undefined;
    const rangeFilter = spanReadRangeFilter('s', opts.range, eventDateRange);
    const appendOnlyCtes = () =>
      telemetryWithClause([
        traceScopedDedupedSpansCte({
          table: this.table,
          projectId,
          traceIds: normalizedTraceIds,
          ...(eventDateRange ? { eventDateRange } : {}),
          ...(opts.range ? { range: opts.range } : {}),
        }),
      ]);

    if (opts.payloadTier === 'outline') {
      const { rows } =
        this.tableShape === 'append-only'
          ? await this.exec<SpanOutlineRow>(
              sql`
                ${appendOnlyCtes()}
                SELECT ${outlineSpanColumns(sql`s`)}
                FROM ${DEDUPED_SPANS_TABLE} AS s
                ${spanOrder}
                ${fetchLimit}
              `,
              opts,
            )
          : await this.exec<SpanOutlineRow>(
              sql`
                SELECT ${outlineSpanColumns(sql`s`)}
                FROM ${this.table} AS s
                WHERE s.project_id = ${projectId}
                  AND s.trace_id ${traceIdFilter}
                  ${rangeFilter}
                ${spanOrder}
                ${fetchLimit}
              `,
              opts,
            );
      return budgetedSpans(rows, maxSpans, spanFromOutlineRow);
    }

    const { rows } =
      this.tableShape === 'append-only'
        ? await this.exec<SpanRow>(
            sql`
              ${appendOnlyCtes()}
              SELECT ${fullSpanColumns(sql`s`)}
              FROM ${DEDUPED_SPANS_TABLE} AS s
              ${spanOrder}
              ${fetchLimit}
            `,
            opts,
          )
        : await this.exec<SpanRow>(
            sql`
              SELECT ${fullSpanColumns(sql`s`)}
              FROM ${this.table} AS s
              WHERE s.project_id = ${projectId}
                AND s.trace_id ${traceIdFilter}
                ${rangeFilter}
              ${spanOrder}
              ${fetchLimit}
            `,
            opts,
          );
    return budgetedSpans(rows, maxSpans, spanFromRow);
  }

  async listTaskRunSpans(
    projectId: string,
    taskRunId: string,
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult> {
    const maxSpans = Math.max(0, Math.floor(opts.budget.maxSpans));
    const normalizedRunId = taskRunId.trim();
    if (maxSpans === 0) return { spans: [], truncated: false };
    if (!normalizedRunId) return { spans: [], truncated: false };
    const fetchLimit = sql`LIMIT ${maxSpans + 1}`;
    const spanOrder = sql`ORDER BY s.start_ms ASC, s.span_id ASC`;
    const eventDateRange = opts.range
      ? eventDateRangeFromMs(opts.range.startMs, opts.range.endMs)
      : undefined;
    const rangeFilter = spanReadRangeFilter('s', opts.range, eventDateRange);
    const taskRunFilter = sql`WHERE s.task_run_id = ${normalizedRunId}`;

    if (this.tableShape === 'append-only') {
      const ctes = telemetryWithClause([
        dedupedSpansCte({
          table: this.table,
          projectId,
          taskRunIds: [normalizedRunId],
          ...(eventDateRange ? { eventDateRange } : {}),
        }),
      ]);
      if (opts.payloadTier === 'outline') {
        const { rows } = await this.exec<SpanOutlineRow>(
          sql`
            ${ctes}
            SELECT ${outlineSpanColumns(sql`s`)}
            FROM ${DEDUPED_SPANS_TABLE} AS s
            ${taskRunFilter}
            ${rangeFilter}
            ${spanOrder}
            ${fetchLimit}
          `,
          opts,
        );
        return budgetedSpans(rows, maxSpans, spanFromOutlineRow);
      }
      const { rows } = await this.exec<SpanRow>(
        sql`
          ${ctes}
          SELECT ${fullSpanColumns(sql`s`)}
          FROM ${DEDUPED_SPANS_TABLE} AS s
          ${taskRunFilter}
          ${rangeFilter}
          ${spanOrder}
          ${fetchLimit}
        `,
        opts,
      );
      return budgetedSpans(rows, maxSpans, spanFromRow);
    }

    if (opts.payloadTier === 'outline') {
      const { rows } = await this.exec<SpanOutlineRow>(
        sql`
          SELECT ${outlineSpanColumns(sql`s`)}
          FROM ${this.table} AS s
          WHERE s.project_id = ${projectId} AND s.task_run_id = ${normalizedRunId}
          ${rangeFilter}
          ${spanOrder}
          ${fetchLimit}
        `,
        opts,
      );
      return budgetedSpans(rows, maxSpans, spanFromOutlineRow);
    }

    const { rows } = await this.exec<SpanRow>(
      sql`
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${this.table} AS s
        WHERE s.project_id = ${projectId} AND s.task_run_id = ${normalizedRunId}
        ${rangeFilter}
        ${spanOrder}
        ${fetchLimit}
      `,
      opts,
    );
    return budgetedSpans(rows, maxSpans, spanFromRow);
  }

  async listTraceSpansByKeys(
    projectId: string,
    keys: readonly TraceSpanKey[],
    opts: Pick<TraceReadOptions, 'signal'> = {},
  ): Promise<OTelSpan[]> {
    const normalizedKeys = uniqueTraceSpanKeys(keys);
    if (normalizedKeys.length === 0) return [];
    const keyFilter = traceSpanKeyFilter('s', normalizedKeys);

    if (this.tableShape === 'append-only') {
      const ctes = telemetryWithClause([
        dedupedSpansCte({ table: this.table, projectId, spanKeys: normalizedKeys }),
      ]);
      const { rows } = await this.exec<SpanRow>(
        sql`
          ${ctes}
          SELECT ${fullSpanColumns(sql`s`)}
          FROM ${DEDUPED_SPANS_TABLE} AS s
          WHERE ${keyFilter}
          ORDER BY s.trace_id ASC, s.start_ms ASC, s.span_id ASC
        `,
        opts,
      );
      return rows.map(spanFromRow);
    }

    const { rows } = await this.exec<SpanRow>(
      sql`
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${this.table} AS s
        WHERE s.project_id = ${projectId}
          AND ${keyFilter}
        ORDER BY s.trace_id ASC, s.start_ms ASC, s.span_id ASC
      `,
      opts,
    );
    return rows.map(spanFromRow);
  }

  async getConversationSpan(
    projectId: string,
    conversationId: string,
    spanId: string,
    opts?: Pick<TraceReadOptions, 'signal' | 'range'>,
  ): Promise<OTelSpan | null> {
    const eventDateRange = opts?.range
      ? eventDateRangeFromMs(opts.range.startMs, opts.range.endMs)
      : undefined;
    if (this.tableShape === 'append-only') {
      const ctes = telemetryWithClause([
        dedupedSpansCte({
          table: this.table,
          projectId,
          conversationIds: [conversationId],
          ...(eventDateRange ? { eventDateRange } : {}),
        }),
      ]);
      const { rows } = await this.exec<SpanRow>(
        sql`
          ${ctes}
          SELECT ${fullSpanColumns(sql`s`)}
          FROM ${DEDUPED_SPANS_TABLE} AS s
          WHERE s.conversation_id = ${conversationId}
            AND s.span_id = ${spanId}
          ${spanReadRangeFilter('s', opts?.range, eventDateRange)}
          ORDER BY s.start_ms ASC, s.span_id ASC
          LIMIT 1
        `,
        opts,
      );
      return rows[0] ? spanFromRow(rows[0]) : null;
    }
    const { rows } = await this.exec<SpanRow>(
      sql`
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${this.table} AS s
        WHERE s.project_id = ${projectId}
          AND s.conversation_id = ${conversationId}
          AND s.span_id = ${spanId}
          ${spanReadRangeFilter('s', opts?.range, eventDateRange)}
        LIMIT 1
      `,
      opts,
    );
    return rows[0] ? spanFromRow(rows[0]) : null;
  }

  async listTraceSpansPage(
    projectId: string,
    traceId: string,
    opts: TraceSpanListOptions = {},
  ): Promise<SpanListResult> {
    if (this.tableShape === 'append-only') {
      return this.listAppendOnlyTraceSpansPage(projectId, traceId, opts);
    }
    const limit = clampLimit(opts.limit);
    const fetchLimit = limit + 1;
    // The summary's single event_date is not a safe bound for trace-scoped
    // reads: a trace can span UTC days, and stale/legacy spans may have an
    // earlier (even 1970) day than the guard spans appended later. Read all
    // spans of the trace and let the keyset cursor paginate them.
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    const cursorFilter = spanListCursorFilter('s', opts.cursor);
    const { rows } = await this.exec<SpanRow>(
      sql`
        ${ctes}
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${sourceTable} AS s
        WHERE s.project_id = ${projectId}
          AND s.trace_id = ${traceId}
          ${cursorFilter}
        ORDER BY s.start_ms ASC, s.span_id ASC
        LIMIT ${fetchLimit}
      `,
      opts,
    );
    const limitedRows = rows.slice(0, limit);
    return {
      spans: limitedRows.map(spanFromRow),
      pagination: {
        limit,
        nextCursor: rows.length > limit ? spanListCursorFromRow(limitedRows.at(-1)) : null,
      },
    };
  }

  async getTraceOverview(
    projectId: string,
    traceId: string,
    opts: TraceOverviewOptions = {},
  ): Promise<TraceOverview | null> {
    if (this.tableShape === 'append-only') {
      return this.getAppendOnlyTraceOverview(projectId, traceId, opts);
    }
    const spanCursor = decodeTraceSpanCursor(opts.spanCursor);
    const spanLimit = normalizeTraceSpanLimit(opts.spanLimit);
    const fetchLimit = spanLimit === null ? null : spanLimit + 1;
    const summaryRow = await this.traceSummaryRow(projectId, traceId, opts);
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    const cursorFilter = spanCursor
      ? sql`AND (start_ms > ${spanCursor.startMs} OR (start_ms = ${spanCursor.startMs} AND span_id > ${spanCursor.spanId}))`
      : sql``;
    const spanResult = await this.exec<TraceSpanProjectionRow>(
      sql`
        ${ctes}
        SELECT trace_id, span_id, parent_span_id, name, kind,
               start_ms, end_ms, status, user_id, conversation_id,
               environment, span_type, provider_name, request_model, response_model,
               input_tokens, output_tokens,
               reasoning_output_tokens, cache_creation_input_tokens, cache_read_input_tokens,
               input_cost_usd, output_cost_usd, reasoning_output_cost_usd,
               cache_creation_input_cost_usd, cache_read_input_cost_usd,
               total_cost_usd
        FROM ${sourceTable}
        WHERE project_id = ${projectId}
          AND trace_id = ${traceId}
          ${cursorFilter}
        ORDER BY start_ms ASC, span_id ASC
        ${fetchLimit === null ? sql`` : sql`LIMIT ${fetchLimit}`}
      `,
      opts,
    );
    const rows = spanResult.rows;
    const limitedRows = spanLimit === null ? rows : rows.slice(0, spanLimit);
    const aggregate = summaryRow
      ? null
      : await this.traceOverviewAggregate(projectId, traceId, opts);
    const totalSpanCount =
      nullableNumber(summaryRow?.span_count) ??
      (aggregate ? (nullableNumber(aggregate.span_count) ?? 0) : rows.length);
    const hasMoreSpans = spanLimit === null ? false : rows.length > spanLimit;
    const nextSpanCursor = hasMoreSpans ? traceSpanCursorFromRows(limitedRows) : null;
    const spanSummaries = traceSpanSummariesFromRows(limitedRows);
    const summary = summaryRow
      ? traceOverviewSummaryFromSummaryRow(summaryRow)
      : traceOverviewSummaryFromRows(
          traceId,
          limitedRows,
          aggregate,
          await this.traceIoPreviewAnchor(projectId, traceId, opts),
        );
    if (!summary) return null;
    return {
      summary,
      spanSummaries,
      spanLimit,
      nextSpanCursor,
      hasMoreSpans,
      totalSpanCount,
    };
  }

  /**
   * Elect the trace-level input/output previews with the same SQL rule the
   * materialized summary uses. The no-summary fallback must not derive them from
   * the paginated span window, which may not contain the trace's last turn.
   */
  private async traceIoPreviewAnchor(
    projectId: string,
    traceId: string,
    opts: TraceOverviewOptions,
  ): Promise<TraceIoPreviewAnchor> {
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [dedupedSpansCte({ table: this.table, projectId })]),
    );
    const { rows } = await this.exec<{
      input_preview: string | null;
      output_preview: string | null;
    }>(
      sql`
        ${ctes}
        SELECT ${traceIoAnchorRollups()}
        FROM (
          SELECT input_preview, output_preview, ${traceIoAnchorRanks()}
          FROM ${sourceTable}
          WHERE project_id = ${projectId}
            AND trace_id = ${traceId}
        ) AS ranked
      `,
      opts,
    );
    const anchor = rows[0];
    return {
      inputPreview: nullableString(anchor?.input_preview),
      outputPreview: nullableString(anchor?.output_preview),
    };
  }

  async getTraceRootSpanIds(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    const ids = [...new Set(traceIds.map((traceId) => traceId.trim()).filter(Boolean))];
    const roots = new Map<string, string | null>();
    if (ids.length === 0) return roots;
    const readTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId, traceIds: ids }),
      ]),
    );
    const { rows } = await this.exec<RootSpanRow>(sql`
      ${ctes}
      SELECT
        trace_id,
        coalesce(
          min(span_id) FILTER (WHERE parent_span_id IS NULL OR parent_span_id = ''),
          min(span_id)
        ) AS root_span_id
      FROM ${readTable}
      WHERE project_id = ${projectId}
        AND trace_id IN (${sql.join(
          ids.map((traceId) => sql`${traceId}`),
          sql`, `,
        )})
        AND (scope_name IS DISTINCT FROM ${CHECK_ANALYSIS_SCOPE})
      GROUP BY trace_id
    `);
    for (const row of rows) {
      const traceId = typeof row.trace_id === 'string' ? row.trace_id : '';
      if (traceId) roots.set(traceId, nullableString(row.root_span_id));
    }
    return roots;
  }

  private async listAppendOnlyTraceSpans(projectId: string, traceId: string): Promise<OTelSpan[]> {
    const ctes = this.appendOnlyTraceReadCtes(projectId, traceId);
    const { rows } = await this.exec<SpanRow>(sql`
      ${ctes}
      SELECT ${fullSpanColumns(sql`s`)}
      FROM ${DEDUPED_SPANS_TABLE} AS s
      ORDER BY s.start_ms ASC, s.span_id ASC
    `);
    return rows.map(spanFromRow);
  }

  private async listAppendOnlyTraceSpansPage(
    projectId: string,
    traceId: string,
    opts: TraceSpanListOptions,
  ): Promise<SpanListResult> {
    const limit = clampLimit(opts.limit);
    const fetchLimit = limit + 1;
    const ctes = this.appendOnlyTraceReadCtes(projectId, traceId, {
      spanCursor: opts.cursor ?? null,
    });
    const { rows } = await this.exec<SpanRow>(
      sql`
        ${ctes}
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${DEDUPED_SPANS_TABLE} AS s
        ORDER BY s.start_ms ASC, s.span_id ASC
        LIMIT ${fetchLimit}
      `,
      opts,
    );
    const limitedRows = rows.slice(0, limit);
    return {
      spans: limitedRows.map(spanFromRow),
      pagination: {
        limit,
        nextCursor: rows.length > limit ? spanListCursorFromRow(limitedRows.at(-1)) : null,
      },
    };
  }

  private async getAppendOnlyTraceOverview(
    projectId: string,
    traceId: string,
    opts: TraceOverviewOptions,
  ): Promise<TraceOverview | null> {
    const spanCursor = decodeTraceSpanCursor(opts.spanCursor);
    const spanLimit = normalizeTraceSpanLimit(opts.spanLimit);
    const fetchLimit = spanLimit === null ? null : spanLimit + 1;
    const ctes = telemetryWithClause([
      dedupedTraceSummariesCte({
        table: this.traceSummariesTable,
        projectId,
        traceIds: [traceId],
      }),
      // A trace can span multiple UTC days. Only the page cursor gives a
      // safe lower partition bound; the summary's day is not the span's day.
      dedupedSpansCte({
        table: this.table,
        projectId,
        traceIds: [traceId],
        ...(spanCursor
          ? { eventDateRange: eventDateRangeFromMs(spanCursor.startMs, undefined) }
          : {}),
      }),
    ]);
    const { rows } = await this.exec<AppendOnlyTraceOverviewRow>(
      sql`
        ${ctes}
        SELECT ts.trace_id AS summary_trace_id,
               ts.event_date AS summary_event_date,
               ts.root_span_id AS summary_root_span_id,
               ts.root_span_name AS summary_root_span_name,
               ts.started_at AS summary_started_at,
               ts.finished_at AS summary_finished_at,
               ts.duration_ms AS summary_duration_ms,
               ts.span_count AS summary_span_count,
               ts.error_span_count AS summary_error_span_count,
               ts.total_cost_usd AS summary_total_cost_usd,
               ts.environments AS summary_environments,
               ts.types AS summary_types,
               ts.models AS summary_models,
               ts.providers AS summary_providers,
               ts.user_id AS summary_user_id,
               ts.conversation_id AS summary_conversation_id,
               ts.input_preview AS summary_input_preview,
               ts.output_preview AS summary_output_preview,
               s.trace_id, s.span_id, s.parent_span_id, s.name, s.kind,
               s.start_ms, s.end_ms, s.status, s.user_id, s.conversation_id,
               s.environment, s.span_type, s.provider_name, s.request_model, s.response_model,
               s.input_tokens, s.output_tokens,
               s.reasoning_output_tokens, s.cache_creation_input_tokens, s.cache_read_input_tokens,
               s.input_cost_usd, s.output_cost_usd, s.reasoning_output_cost_usd,
               s.cache_creation_input_cost_usd, s.cache_read_input_cost_usd,
               s.total_cost_usd
        FROM ${DEDUPED_TRACE_SUMMARIES_TABLE} AS ts
        LEFT JOIN ${DEDUPED_SPANS_TABLE} AS s
          ON s.project_id = ts.project_id AND s.trace_id = ts.trace_id
          ${spanListCursorFilter('s', spanCursor ?? undefined)}
        ORDER BY s.start_ms ASC, s.span_id ASC
        ${fetchLimit === null ? sql`` : sql`LIMIT ${fetchLimit}`}
      `,
      opts,
    );
    const firstRow = rows[0];
    if (!firstRow || !hasValidAppendOnlySummaryDate(firstRow.summary_event_date)) {
      return null;
    }
    const summaryRow = traceSummaryFromJoinedRow(firstRow);
    const spanRows = rows.flatMap((row) => (row.span_id ? [row as TraceSpanProjectionRow] : []));
    const limitedRows = spanLimit === null ? spanRows : spanRows.slice(0, spanLimit);
    const hasMoreSpans = spanLimit === null ? false : spanRows.length > spanLimit;
    return {
      summary: traceOverviewSummaryFromSummaryRow(summaryRow),
      spanSummaries: traceSpanSummariesFromRows(limitedRows),
      spanLimit,
      nextSpanCursor: hasMoreSpans ? traceSpanCursorFromRows(limitedRows) : null,
      hasMoreSpans,
      totalSpanCount: nullableNumber(summaryRow.span_count) ?? 0,
    };
  }

  private appendOnlyTraceReadCtes(
    projectId: string,
    traceId: string,
    opts: {
      spanCursor?: ReturnType<typeof decodeTraceSpanCursor>;
      spanId?: string;
    } = {},
  ): SQL {
    return telemetryWithClause([
      traceScopedDedupedSpansCte({
        table: this.table,
        projectId: projectId,
        traceIds: [traceId],
        spanCursor: opts.spanCursor,
        spanId: opts.spanId,
      }),
    ]);
  }

  private async traceSummaryRow(
    projectId: string,
    traceId: string,
    opts?: TraceReadOptions,
  ): Promise<TraceSummaryRow | null> {
    const { rows } = await this.exec<TraceSummaryRow>(
      sql`
        SELECT trace_id, event_date, root_span_id, root_span_name, started_at, finished_at, duration_ms,
               span_count, error_span_count, total_cost_usd, environments, types, models,
               providers, user_id, conversation_id, input_preview, output_preview
        FROM ${this.traceSummariesTable}
        WHERE project_id = ${projectId}
          AND trace_id = ${traceId}
        LIMIT 1
      `,
      opts,
    );
    return rows[0] ?? null;
  }

  private async traceOverviewAggregate(
    projectId: string,
    traceId: string,
    opts?: TraceReadOptions,
  ): Promise<TraceOverviewAggregateRow | null> {
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    const { rows } = await this.exec<TraceOverviewAggregateRow>(
      sql`
        ${ctes}
        SELECT count(*) AS span_count,
               sum(CASE WHEN upper(status) = 'ERROR' AND scope_name IS DISTINCT FROM ${CHECK_ANALYSIS_SCOPE} THEN 1 ELSE 0 END) AS error_span_count,
               min(start_ms) AS start_ms,
               max(end_ms) AS end_ms,
               sum(total_cost_usd) AS total_cost_usd
        FROM ${sourceTable}
            WHERE project_id = ${projectId}
              AND trace_id = ${traceId}
      `,
      opts,
    );
    return rows[0] ?? null;
  }

  async getSpan(
    projectId: string,
    traceId: string,
    spanId: string,
    opts?: TraceReadOptions,
  ): Promise<OTelSpan | null> {
    const eventDateRange = opts?.range
      ? eventDateRangeFromMs(opts.range.startMs, opts.range.endMs)
      : undefined;
    if (this.tableShape === 'append-only') {
      const ctes = telemetryWithClause([
        dedupedSpansCte({
          table: this.table,
          projectId,
          spanKeys: [{ traceId, spanId }],
          ...(eventDateRange ? { eventDateRange } : {}),
        }),
      ]);
      const { rows } = await this.exec<SpanRow>(
        sql`
          ${ctes}
          SELECT ${fullSpanColumns(sql`s`)}
          FROM ${DEDUPED_SPANS_TABLE} AS s
          WHERE TRUE
          ${spanReadRangeFilter('s', opts?.range, eventDateRange)}
          ORDER BY s.start_ms ASC, s.span_id ASC
          LIMIT 1
        `,
        opts,
      );
      return rows[0] ? spanFromRow(rows[0]) : null;
    }
    const { rows } = await this.exec<SpanRow>(
      sql`
        SELECT ${fullSpanColumns(sql`s`)}
        FROM ${this.table} AS s
        WHERE s.project_id = ${projectId}
          AND s.trace_id = ${traceId}
          AND s.span_id = ${spanId}
          ${spanReadRangeFilter('s', opts?.range, eventDateRange)}
        LIMIT 1
      `,
      opts,
    );
    return rows[0] ? spanFromRow(rows[0]) : null;
  }

  async listSpans(projectId: string, opts: SpanListOptions = {}): Promise<SpanListResult> {
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const limit = clampLimit(opts.limit);
    const fetchLimit = limit + 1;
    const spanCte = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    if (!opts.includePayload) {
      const cursorFilter = spanListCursorFilter('', opts.cursor);
      const boundsFilter = spanListBoundsFilter('', opts);
      const { rows } = await this.exec<SpanProjectionListRow>(sql`
        ${spanCte}
        SELECT trace_id, span_id, parent_span_id, name, kind, start_ms, end_ms, status,
               user_id, user_hash, conversation_id, scope_name, span_type, operation_name,
               provider_name, request_model, response_model, agent_id, agent_name,
               workflow_name, tool_name, tool_type, data_source_id, output_type,
               server_address, response_id, stream, error_type, input_tokens, output_tokens,
               reasoning_output_tokens, cache_creation_input_tokens, cache_read_input_tokens,
               input_cost_usd, output_cost_usd, reasoning_output_cost_usd,
               cache_creation_input_cost_usd, cache_read_input_cost_usd, total_cost_usd,
               matched_model_name, pricing_source, events_json
        FROM ${sourceTable}
        WHERE project_id = ${projectId}
          AND ingested_at >= ${opts.ingestedAfterMs ?? 0}
          ${boundsFilter}
          ${cursorFilter}
        ORDER BY start_ms ASC, span_id ASC
        LIMIT ${fetchLimit}
      `);
      const limitedRows = rows.slice(0, limit);
      return {
        spans: limitedRows.map(spanFromProjectionRow),
        pagination: {
          limit,
          nextCursor: rows.length > limit ? spanListCursorFromRow(limitedRows.at(-1)) : null,
        },
      };
    }

    const cursorFilter = spanListCursorFilter('s', opts.cursor);
    const boundsFilter = spanListBoundsFilter('s', opts);
    const { rows } = await this.exec<SpanRow>(sql`
      ${spanCte}
      SELECT s.project_id, s.trace_id, s.span_id, s.parent_span_id, s.name, s.kind,
             s.start_ms, s.end_ms, s.status, s.raw_span_json, s.user_id, s.conversation_id,
             s.input_cost_usd, s.output_cost_usd, s.reasoning_output_cost_usd,
             s.cache_creation_input_cost_usd, s.cache_read_input_cost_usd,
             s.total_cost_usd, s.cost_metadata_json, s.matched_model_name,
             s.pricing_source, s.events_json
      FROM ${sourceTable} AS s
      WHERE s.project_id = ${projectId}
        AND s.ingested_at >= ${opts.ingestedAfterMs ?? 0}
        ${boundsFilter}
        ${cursorFilter}
      ORDER BY s.start_ms ASC, s.span_id ASC
      LIMIT ${fetchLimit}
    `);
    const limitedRows = rows.slice(0, limit);
    return {
      spans: limitedRows.map(spanFromRow),
      pagination: {
        limit,
        nextCursor: rows.length > limit ? spanListCursorFromRow(limitedRows.at(-1)) : null,
      },
    };
  }

  async countSpans(projectId: string): Promise<number> {
    const sourceTable = telemetryReadTable(this.tableShape, this.table, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.table, projectId: projectId }),
      ]),
    );
    const { rows } = await this.exec<{ n: number | string }>(sql`
      ${ctes}
      SELECT count(*) AS n
      FROM ${sourceTable}
      WHERE project_id = ${projectId}
    `);
    return Number(rows[0]?.n ?? 0);
  }

  async clear(projectId: string): Promise<void> {
    await executeRequiredTelemetryTransaction(this.executor, 'clearSpans', async (executor) => {
      await executor.execute(
        compileSqlObject(sql`DELETE FROM ${this.table} WHERE project_id = ${projectId}`),
      );
      await this.traceSummaryMaterializer.clearInTransaction(executor, projectId);
    });
  }
}

export function createDuckDBTraceStore(opts: DuckDBTraceStoreOptions): TraceStore {
  return new DuckDBTraceStore(opts);
}

/**
 * Full-payload span column list for a trace-scoped read. Every span hydrates
 * its raw JSON plus hot cost columns.
 */
function fullSpanColumns(alias: SQL): SQL {
  return sql`
    ${alias}.project_id, ${alias}.trace_id, ${alias}.span_id, ${alias}.parent_span_id,
    ${alias}.name, ${alias}.kind, ${alias}.start_ms, ${alias}.end_ms, ${alias}.status,
    ${alias}.raw_span_json, ${alias}.user_id, ${alias}.conversation_id,
    ${alias}.input_cost_usd, ${alias}.output_cost_usd, ${alias}.reasoning_output_cost_usd,
    ${alias}.cache_creation_input_cost_usd, ${alias}.cache_read_input_cost_usd,
    ${alias}.total_cost_usd, ${alias}.cost_metadata_json, ${alias}.matched_model_name,
    ${alias}.pricing_source, ${alias}.events_json
  `;
}

/**
 * Outline-tier span column list: every indexed hot column, with the raw span
 * JSON retained only for GenAI-semantic spans and NULLed for unrelated
 * infrastructure spans. This is the SQL side of the `outline` payload tier —
 * the large JSON column never leaves storage for non-semantic rows.
 */
function outlineSpanColumns(alias: SQL): SQL {
  const rawSelection = sql`
    CASE WHEN (
      ${alias}.span_type IS NOT NULL OR ${alias}.operation_name IS NOT NULL
      OR ${alias}.provider_name IS NOT NULL OR ${alias}.request_model IS NOT NULL
      OR ${alias}.response_model IS NOT NULL OR ${alias}.agent_id IS NOT NULL
      OR ${alias}.agent_name IS NOT NULL OR ${alias}.workflow_name IS NOT NULL
      OR ${alias}.tool_name IS NOT NULL OR ${alias}.tool_type IS NOT NULL
      OR ${alias}.data_source_id IS NOT NULL OR ${alias}.output_type IS NOT NULL
    ) THEN ${alias}.raw_span_json ELSE NULL END
  `;
  return sql`
    ${alias}.project_id, ${alias}.trace_id, ${alias}.span_id, ${alias}.parent_span_id,
    ${alias}.name, ${alias}.kind, ${alias}.start_ms, ${alias}.end_ms, ${alias}.status,
    ${alias}.user_id, ${alias}.user_hash, ${alias}.conversation_id, ${alias}.scope_name,
    ${alias}.span_type, ${alias}.operation_name, ${alias}.provider_name,
    ${alias}.request_model, ${alias}.response_model, ${alias}.agent_id, ${alias}.agent_name,
    ${alias}.workflow_name, ${alias}.tool_name, ${alias}.tool_type, ${alias}.data_source_id,
    ${alias}.output_type, ${alias}.server_address, ${alias}.response_id, ${alias}.stream,
    ${alias}.error_type, ${alias}.input_tokens, ${alias}.output_tokens,
    ${alias}.reasoning_output_tokens, ${alias}.cache_creation_input_tokens,
    ${alias}.cache_read_input_tokens, ${alias}.input_cost_usd, ${alias}.output_cost_usd,
    ${alias}.reasoning_output_cost_usd, ${alias}.cache_creation_input_cost_usd,
    ${alias}.cache_read_input_cost_usd, ${alias}.total_cost_usd, ${alias}.matched_model_name,
    ${alias}.pricing_source, ${alias}.events_json, ${alias}.cost_metadata_json,
    ${rawSelection} AS raw_span_json
  `;
}

/** Trims the over-fetched row to the budget and reports whether more existed. */
function budgetedSpans<TRow>(
  rows: readonly TRow[],
  maxSpans: number,
  toSpan: (row: TRow) => OTelSpan,
): BudgetedSpanResult {
  return {
    spans: rows.slice(0, maxSpans).map(toSpan),
    truncated: rows.length > maxSpans,
  };
}

function traceScopedDedupedSpansCte(input: {
  table: SQL;
  projectId: string;
  traceIds: readonly string[];
  spanCursor?: ReturnType<typeof decodeTraceSpanCursor>;
  spanId?: string;
  eventDateRange?: EventDateRange;
  range?: TraceRangeBounds;
}): SQL {
  const conditions: SQL[] = [
    sql`s.project_id = ${input.projectId}`,
    sql`s.trace_id IN (${sql.join(
      input.traceIds.map((traceId) => sql`${traceId}`),
      sql`, `,
    )})`,
  ];
  if (input.spanId) conditions.push(sql`s.span_id = ${input.spanId}`);
  if (input.spanCursor) {
    conditions.push(sql`
      (
        s.start_ms > ${input.spanCursor.startMs}
        OR (
          s.start_ms = ${input.spanCursor.startMs}
          AND s.span_id > ${input.spanCursor.spanId}
        )
      )
    `);
  }
  if (input.eventDateRange?.startDate) {
    conditions.push(sql`s.event_date >= ${input.eventDateRange.startDate}`);
  }
  if (input.eventDateRange?.endDate) {
    conditions.push(sql`s.event_date <= ${input.eventDateRange.endDate}`);
  }
  if (input.range) {
    conditions.push(sql`s.start_ms >= ${input.range.startMs}`);
    conditions.push(sql`s.start_ms <= ${input.range.endMs}`);
  }
  return appendOnlyDedupeCte({
    cte: DEDUPED_SPANS_TABLE,
    table: sql`${input.table} AS s`,
    selection: sql`s.*`,
    rankedAlias: sql`ranked_trace_spans`,
    partitionBy: [sql`s.project_id`, sql`s.id`],
    orderBy: [sql`s.ingested_at DESC`, sql`s.start_ms DESC`, sql`s.span_id DESC`],
    conditions,
  });
}

/**
 * Applies an optional start-time/event-date bound to a span read. The bound is
 * a pruning hint; callers pad it around the traces they need.
 */
function spanReadRangeFilter(
  alias: 's' | '',
  range: TraceRangeBounds | undefined,
  eventDateRange: EventDateRange | undefined,
): SQL {
  if (!range) return sql``;
  const startColumn = alias ? sql.raw(`${alias}.start_ms`) : sql.raw('start_ms');
  const eventDateColumn = alias ? sql.raw(`${alias}.event_date`) : sql.raw('event_date');
  return sql`
    AND ${startColumn} >= ${range.startMs}
    AND ${startColumn} <= ${range.endMs}
    ${eventDateRange?.startDate ? sql`AND ${eventDateColumn} >= ${eventDateRange.startDate}` : sql``}
    ${eventDateRange?.endDate ? sql`AND ${eventDateColumn} <= ${eventDateRange.endDate}` : sql``}
  `;
}

function traceSummaryFromJoinedRow(row: JoinedTraceSummaryRow): TraceSummaryRow {
  return {
    trace_id: row.summary_trace_id,
    event_date: row.summary_event_date,
    root_span_id: row.summary_root_span_id,
    root_span_name: row.summary_root_span_name,
    started_at: row.summary_started_at,
    finished_at: row.summary_finished_at,
    duration_ms: row.summary_duration_ms,
    span_count: row.summary_span_count,
    error_span_count: row.summary_error_span_count,
    total_cost_usd: row.summary_total_cost_usd,
    environments: row.summary_environments,
    types: row.summary_types,
    models: row.summary_models,
    providers: row.summary_providers,
    user_id: row.summary_user_id,
    conversation_id: row.summary_conversation_id,
    input_preview: row.summary_input_preview,
    output_preview: row.summary_output_preview,
  };
}

function hasValidAppendOnlySummaryDate(value: string | null | undefined): boolean {
  const rawEventDate = value?.trim();
  if (!rawEventDate) return false;
  if (!normalizeEventDate(rawEventDate)) {
    throw new Error(`Trace summary row has invalid event_date: ${rawEventDate}`);
  }
  return true;
}

function uniqueTraceSpanKeys(keys: readonly TraceSpanKey[]): TraceSpanKey[] {
  const unique = new Map<string, TraceSpanKey>();
  for (const key of keys) {
    const traceId = key.traceId.trim();
    const spanId = key.spanId.trim();
    if (traceId && spanId) unique.set(`${traceId}\u0000${spanId}`, { traceId, spanId });
  }
  return [...unique.values()];
}

function traceSpanKeyFilter(alias: 's' | '', keys: readonly TraceSpanKey[]): SQL {
  const traceColumn = alias ? sql.raw(`${alias}.trace_id`) : sql.raw('trace_id');
  const spanColumn = alias ? sql.raw(`${alias}.span_id`) : sql.raw('span_id');
  return sql`(${sql.join(
    keys.map((key) => sql`(${traceColumn} = ${key.traceId} AND ${spanColumn} = ${key.spanId})`),
    sql` OR `,
  )})`;
}

function spanListBoundsFilter(alias: 's' | '', opts: SpanListOptions): SQL {
  if (opts.startMs === undefined && opts.endMs === undefined) return sql``;
  const column = alias ? sql.raw(`${alias}.start_ms`) : sql.raw('start_ms');
  return sql`
    ${opts.startMs === undefined ? sql`` : sql`AND ${column} >= ${opts.startMs}`}
    ${opts.endMs === undefined ? sql`` : sql`AND ${column} <= ${opts.endMs}`}
  `;
}

function spanListCursorFilter(alias: 's' | '', cursor: SpanListCursor | undefined): SQL {
  if (!cursor) return sql``;
  const startColumn = alias ? sql.raw(`${alias}.start_ms`) : sql.raw('start_ms');
  const spanIdColumn = alias ? sql.raw(`${alias}.span_id`) : sql.raw('span_id');
  return sql`
    AND (
      ${startColumn} > ${cursor.startMs}
      OR (${startColumn} = ${cursor.startMs} AND ${spanIdColumn} > ${cursor.spanId})
    )
  `;
}

function spanListCursorFromRow(
  row: (Pick<SpanProjectionListRow, 'span_id'> & { start_ms: number | string }) | undefined,
): SpanListCursor | null {
  if (!row) return null;
  return { startMs: Math.floor(Number(row.start_ms)), spanId: row.span_id };
}
