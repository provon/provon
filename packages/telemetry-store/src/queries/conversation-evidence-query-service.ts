import { sql, type SQL } from 'drizzle-orm';
import type {
  ConversationActivity,
  ConversationActivityPage,
  ListConversationActivitiesOptions,
  ConversationTraceRef,
  ConversationEvidenceQueryService,
  ConversationEvidenceQueryWindow,
} from '@provon/observability/conversation/evidence-query-service';
import {
  conversationTrajectoriesFromRecords,
  type ConversationTrajectoryRecord,
} from '@provon/observability/conversation/trajectory-projection';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import {
  clampLimit,
  duckDbIdentifier,
  eventDateRangeFromMs,
  numberCol,
  stringArray,
  type EventDateRange,
} from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  appendOnlyTelemetryCtes,
  dedupedSpansCte,
  dedupedTraceSummariesCte,
  DEDUPED_SPANS_TABLE,
  DEDUPED_TRACE_SUMMARIES_TABLE,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_SPANS_TABLE } from '../schema/table-names.js';
import {
  duckDbTelemetrySqlDialect,
  telemetryRegexMatches,
  type TelemetrySqlDialect,
} from '../sql/dialect.js';
import { DIAGNOSTIC_ANALYSIS_SCOPE } from '../traces/analysis-scope.js';

const ALIASED_SPAN_LATENCY_SQL =
  'CASE WHEN s.end_ms >= s.start_ms THEN s.end_ms - s.start_ms ELSE NULL END';
const ALIASED_MODEL_DIMENSION = sql.raw(
  `coalesce(s.matched_model_name, s.response_model, s.request_model, 'unknown')`,
);
const ALIASED_ERROR_CONDITION = sql.raw(`s.status = 'ERROR' OR s.error_type IS NOT NULL`);
/** The window-scoped source CTE used by conversation evidence reads. */
const SOURCE_SPANS = sql.raw('trace_analysis_window_spans');
/** A single-conversation trajectory should stay compact enough for LLM prompts. */
const TRAJECTORY_HEAD_STEP_LIMIT = 12;
const TRAJECTORY_TAIL_STEP_LIMIT = 12;
const TRAJECTORY_SAMPLE_STEP_LIMIT = 120;
const TRAJECTORY_ANCHOR_NEIGHBORHOOD = 2;
const ALIASED_TOOL_SPAN_CONDITION = sql.raw(
  "s.tool_name IS NOT NULL OR s.tool_type IS NOT NULL OR lower(coalesce(s.span_type, '')) = 'tool' OR lower(coalesce(s.operation_name, '')) = 'execute_tool'",
);
const ALIASED_TOOL_DIMENSION = sql.raw("coalesce(s.tool_name, s.tool_type, 'unknown')");
/** Sampled trace ids attached to conversation activity. */
const SAMPLE_TRACE_LIMIT = 5;
const MAX_CONVERSATION_QUERY_ROWS = 200;

type ConversationTrajectoryRow = ConversationTrajectoryRecord;

interface ConversationRefRow {
  [key: string]: unknown;
  trace_id: unknown;
  conversation_id: unknown;
  started_at: unknown;
  last_activity_at: unknown;
}

interface ConversationActivityRow {
  [key: string]: unknown;
  conversation_id: unknown;
  first_activity_at: unknown;
  last_activity_at: unknown;
  trace_count: unknown;
  sample_trace_ids: unknown;
}

export interface DuckDBConversationEvidenceQueryServiceOptions {
  executor: TelemetryQueryExecutor;
  table?: string;
  /**
   * Materialized per-trace summaries used by the activity aggregates
   * (`conversationRefsForTraces`, `conversationActivity`,
   * `listConversationActivities`). Trajectory detail reads always use the
   * spans table; aggregates never scan raw spans when summaries are wired.
   */
  traceSummariesTable?: string;
  tableShape?: TelemetryTableShape;
  sqlDialect?: TelemetrySqlDialect;
}

/**
 * DuckDB-backed conversation evidence reads. Queries remain scoped to one project
 * and dedupe append-only rows before deriving activity or trajectory facts.
 */
export class DuckDBConversationEvidenceQueryService implements ConversationEvidenceQueryService {
  private readonly executor: TelemetryQueryExecutor;
  private readonly spansTable: SQL;
  private readonly traceSummariesTable: SQL | null;
  private readonly tableShape: TelemetryTableShape;
  private readonly sqlDialect: TelemetrySqlDialect;

  constructor(opts: DuckDBConversationEvidenceQueryServiceOptions) {
    this.executor = opts.executor;
    this.spansTable = duckDbIdentifier(opts.table ?? DEFAULT_SPANS_TABLE);
    this.traceSummariesTable = opts.traceSummariesTable
      ? duckDbIdentifier(opts.traceSummariesTable)
      : null;
    this.tableShape = opts.tableShape ?? 'unique-key';
    this.sqlDialect = opts.sqlDialect ?? duckDbTelemetrySqlDialect;
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  async conversationRefsForTraces(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ConversationTraceRef[]> {
    const traceFilter = traceIdSubsetCondition(traceIds);
    if (!traceFilter) return [];
    if (this.traceSummariesTable) {
      return this.summaryConversationRefsForTraces(projectId, traceIds);
    }
    const readTable = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    const ctes = appendOnlyTelemetryCtes(this.tableShape, [
      dedupedSpansCte({
        table: this.spansTable,
        projectId: projectId,
        traceIds,
      }),
    ]);
    const query = sql`
      ${optionalWithCtes(ctes)}
      SELECT
        trace_id,
        min(conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '') AS conversation_id,
        min(start_ms) AS started_at,
        max(coalesce(end_ms, start_ms)) AS last_activity_at
      FROM ${readTable}
      WHERE project_id = ${projectId}
        AND ${traceFilter}
        AND (scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE})
      GROUP BY trace_id
      HAVING min(conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '') IS NOT NULL
      LIMIT ${clampLimit(MAX_CONVERSATION_QUERY_ROWS)}
    `;
    const { rows } = await this.exec(query);
    return rows.map((row) => ({
      traceId: String(row.trace_id ?? ''),
      conversationId: String(row.conversation_id ?? ''),
      startedAt: numberCol(row, 'started_at'),
      lastActivityAt: numberCol(row, 'last_activity_at'),
    }));
  }

  async listConversationActivities(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
    options: ListConversationActivitiesOptions = {},
  ): Promise<ConversationActivityPage> {
    const cursor = normalizeConversationActivityCursor(options.cursor);
    const cursorCondition = cursor
      ? sql`
        AND (
          last_activity_at < ${cursor.lastActivityAt}
          OR (last_activity_at = ${cursor.lastActivityAt} AND conversation_id > ${cursor.conversationId})
        )
      `
      : sql``;
    const limit = Math.max(1, clampLimit(options.limit ?? MAX_CONVERSATION_QUERY_ROWS));
    if (this.traceSummariesTable) {
      return this.summaryConversationActivitiesPage(projectId, window, {
        cursorCondition,
        limit,
      });
    }
    const query = sql`
      ${this.withSourceSpans(projectId, window)}, activities AS (
        SELECT
          conversation_id,
          min(start_ms) AS first_activity_at,
          max(coalesce(end_ms, start_ms)) AS last_activity_at,
          count(DISTINCT trace_id) AS trace_count,
          ${sampleTraceIds()} AS sample_trace_ids
        FROM ${SOURCE_SPANS}
        WHERE conversation_id IS NOT NULL AND conversation_id != ''
        GROUP BY conversation_id
      )
      SELECT
        conversation_id,
        first_activity_at,
        last_activity_at,
        trace_count,
        sample_trace_ids
      FROM activities
      WHERE TRUE
        ${cursorCondition}
      ORDER BY last_activity_at DESC, conversation_id ASC
      LIMIT ${limit + 1}
    `;
    const { rows } = await this.exec<ConversationActivityRow>(query);
    const items = rows.slice(0, limit).map((row) => conversationActivityFromRow(row));
    const hasMore = rows.length > limit;
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        hasMore && last
          ? { lastActivityAt: last.lastActivityAt, conversationId: last.conversationId }
          : null,
    };
  }

  async conversationActivity(
    projectId: string,
    conversationId: string,
  ): Promise<ConversationActivity | null> {
    const id = conversationId.trim();
    if (!id) return null;
    if (this.traceSummariesTable) {
      return this.summaryConversationActivity(projectId, id);
    }
    const readTable = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    const ctes = appendOnlyTelemetryCtes(this.tableShape, [
      dedupedSpansCte({
        table: this.spansTable,
        projectId: projectId,
        conversationIds: [id],
      }),
    ]);
    const query = sql`
      ${optionalWithCtes(ctes)}
      SELECT
        conversation_id,
        min(start_ms) AS first_activity_at,
        max(coalesce(end_ms, start_ms)) AS last_activity_at,
        count(DISTINCT trace_id) AS trace_count,
        ${sampleTraceIds()} AS sample_trace_ids
      FROM ${readTable}
      WHERE project_id = ${projectId}
        AND conversation_id = ${id}
        AND (scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE})
      GROUP BY conversation_id
      LIMIT 1
    `;
    const { rows } = await this.exec<ConversationActivityRow>(query);
    const row = rows[0];
    return row ? conversationActivityFromRow(row, id) : null;
  }

  async conversationTrajectoryEvidence(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
  ): Promise<ConversationTrajectoryEvidence[]> {
    const conversationFilter = conversationIdSubsetCondition(window.conversationIds);
    if (!conversationFilter) return [];
    const { rows } = await this.exec<ConversationTrajectoryRow>(
      this.conversationTrajectoryEvidenceQuery(projectId, window),
    );
    return conversationTrajectoriesFromRecords(rows);
  }

  // ── Trace-summary-backed activity aggregates ──────────────────────────
  // One deduped row per trace replaces the raw-spans scan; bounds follow the
  // materialized trace window (started_at, coalesce(finished_at, started_at)).

  private async summaryConversationRefsForTraces(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ConversationTraceRef[]> {
    const { rows } = await this.exec<ConversationRefRow>(sql`
      ${this.summariesWithClause(projectId, { traceIds })}
      SELECT
        trace_id,
        conversation_id,
        started_at,
        coalesce(finished_at, started_at) AS last_activity_at
      FROM ${DEDUPED_TRACE_SUMMARIES_TABLE}
      WHERE conversation_id IS NOT NULL AND conversation_id != ''
      LIMIT ${clampLimit(MAX_CONVERSATION_QUERY_ROWS)}
    `);
    return rows.map((row) => ({
      traceId: String(row.trace_id ?? ''),
      conversationId: String(row.conversation_id ?? ''),
      startedAt: numberCol(row, 'started_at'),
      lastActivityAt: numberCol(row, 'last_activity_at'),
    }));
  }

  private async summaryConversationActivity(
    projectId: string,
    conversationId: string,
  ): Promise<ConversationActivity | null> {
    const { rows } = await this.exec<ConversationActivityRow>(
      sql`
        ${this.summariesWithClause(projectId, { conversationIds: [conversationId] })}
        ${this.conversationActivityAggregateSelect(sql`conversation_id = ${conversationId}`)}
        LIMIT 1
      `,
    );
    const row = rows[0];
    return row ? conversationActivityFromRow(row, conversationId) : null;
  }

  private async summaryConversationActivitiesPage(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
    options: {
      cursorCondition: SQL;
      limit: number;
    },
  ): Promise<ConversationActivityPage> {
    const { rows } = await this.exec<ConversationActivityRow>(sql`
      ${this.summariesWithClause(projectId, {
        eventDateRange: eventDateRangeFromMs(window.startMs, window.endMs),
      })}, activities AS (
        SELECT
          conversation_id,
          min(started_at) AS first_activity_at,
          max(coalesce(finished_at, started_at)) AS last_activity_at,
          count(*) AS trace_count,
          ${sampleTraceIds()} AS sample_trace_ids
        FROM ${DEDUPED_TRACE_SUMMARIES_TABLE}
        WHERE conversation_id IS NOT NULL AND conversation_id != ''
          AND started_at >= ${window.startMs}
          AND started_at <= ${window.endMs}
        GROUP BY conversation_id
      )
      SELECT
        conversation_id,
        first_activity_at,
        last_activity_at,
        trace_count,
        sample_trace_ids
      FROM activities
      WHERE TRUE
        ${options.cursorCondition}
      ORDER BY last_activity_at DESC, conversation_id ASC
      LIMIT ${options.limit + 1}
    `);
    const items = rows.slice(0, options.limit).map((row) => conversationActivityFromRow(row));
    const hasMore = rows.length > options.limit;
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        hasMore && last
          ? { lastActivityAt: last.lastActivityAt, conversationId: last.conversationId }
          : null,
    };
  }

  private summariesWithClause(
    projectId: string,
    scope: {
      traceIds?: readonly string[];
      conversationIds?: readonly string[];
      eventDateRange?: EventDateRange;
    },
  ): SQL {
    return telemetryWithClause([
      dedupedTraceSummariesCte({
        table: this.traceSummariesTable!,
        projectId,
        ...(scope.traceIds ? { traceIds: scope.traceIds } : {}),
        ...(scope.conversationIds ? { conversationIds: scope.conversationIds } : {}),
        ...(scope.eventDateRange ? { eventDateRange: scope.eventDateRange } : {}),
      }),
    ]);
  }

  private conversationActivityAggregateSelect(conversationFilter: SQL): SQL {
    return sql`
      SELECT
        conversation_id,
        min(started_at) AS first_activity_at,
        max(coalesce(finished_at, started_at)) AS last_activity_at,
        count(*) AS trace_count,
        ${sampleTraceIds()} AS sample_trace_ids
      FROM ${DEDUPED_TRACE_SUMMARIES_TABLE}
      WHERE ${conversationFilter}
      GROUP BY conversation_id
    `;
  }

  private conversationTrajectoryEvidenceQuery(
    projectId: string,
    window: ConversationEvidenceQueryWindow,
  ): SQL {
    const outputHasAnchor = telemetryRegexMatches(
      this.sqlDialect,
      sql`coalesce(output_preview, '')`,
      '[A-Z]{2,}-[0-9]+|https?://|[0-9]{2,}',
    );
    return sql`
      ${this.withSourceSpans(projectId, window)}, ordered AS (
        SELECT
          s.conversation_id,
          s.user_id,
          s.trace_id,
          s.span_id,
          s.parent_span_id,
          row_number() OVER (
            PARTITION BY s.conversation_id ORDER BY s.start_ms ASC, s.span_id ASC
          ) AS step_index,
          row_number() OVER (
            PARTITION BY s.conversation_id ORDER BY s.start_ms DESC, s.span_id DESC
          ) AS reverse_step_index,
          CASE
            WHEN lower(coalesce(s.span_type, '')) IN ('inference', 'llm') THEN 'reasoning'
            WHEN lower(coalesce(s.operation_name, '')) = 'execute_tool' OR ${ALIASED_TOOL_SPAN_CONDITION} THEN 'tool_call'
            WHEN lower(coalesce(s.span_type, '')) = 'invoke_agent' THEN 'agent'
            WHEN lower(coalesce(s.span_type, '')) = 'invoke_workflow' THEN 'workflow'
            WHEN lower(coalesce(s.span_type, '')) = 'retrieval' THEN 'retrieval'
            WHEN lower(coalesce(s.span_type, '')) = 'embeddings' THEN 'embeddings'
            ELSE 'other'
          END AS kind,
          coalesce(s.tool_name, s.agent_name, s.workflow_name, s.operation_name, s.name, s.span_id) AS title,
          coalesce(s.status, 'UNSET') AS status,
          (${ALIASED_ERROR_CONDITION}) AS is_error,
          s.start_ms AS started_at,
          s.end_ms AS finished_at,
          ${sql.raw(ALIASED_SPAN_LATENCY_SQL)} AS latency_ms,
          s.operation_name,
          s.agent_id,
          s.agent_name,
          s.workflow_name,
          ${ALIASED_MODEL_DIMENSION} AS model,
          CASE WHEN ${ALIASED_TOOL_SPAN_CONDITION} THEN ${ALIASED_TOOL_DIMENSION} ELSE NULL END AS tool_name,
          s.data_source_id,
          s.input_preview,
          s.output_preview,
          s.raw_span_json,
          s.input_tokens,
          s.output_tokens,
          s.total_cost_usd AS cost_usd,
          count(*) OVER (PARTITION BY s.conversation_id) AS total_steps
        FROM ${SOURCE_SPANS} AS s
        WHERE s.conversation_id IS NOT NULL AND s.conversation_id != ''
      ), anchors AS (
        SELECT
          *,
          CASE
            WHEN is_error THEN 0
            WHEN lower(coalesce(output_preview, '')) LIKE '%error%' THEN 1
            WHEN lower(coalesce(output_preview, '')) LIKE '%not found%' THEN 1
            WHEN lower(coalesce(output_preview, '')) LIKE '%empty%' THEN 1
            WHEN lower(coalesce(output_preview, '')) LIKE '%0 results%' THEN 1
            WHEN lower(coalesce(output_preview, '')) LIKE '%no results%' THEN 1
            WHEN lower(coalesce(input_preview, '')) LIKE '%apply_patch%' THEN 2
            WHEN lower(coalesce(input_preview, '')) LIKE '%git commit%' THEN 2
            WHEN lower(coalesce(input_preview, '')) LIKE '%delete%' THEN 2
            WHEN lower(coalesce(input_preview, '')) LIKE '%overwrite%' THEN 2
            WHEN kind = 'retrieval' THEN 3
            WHEN tool_name IS NOT NULL AND output_preview IS NOT NULL THEN 4
            WHEN ${outputHasAnchor} THEN 5
            ELSE 6
          END AS anchor_priority
        FROM ordered
        WHERE is_error
          OR kind = 'retrieval'
          OR (tool_name IS NOT NULL AND output_preview IS NOT NULL)
          OR lower(coalesce(output_preview, '')) LIKE '%error%'
          OR lower(coalesce(output_preview, '')) LIKE '%not found%'
          OR lower(coalesce(output_preview, '')) LIKE '%empty%'
          OR lower(coalesce(output_preview, '')) LIKE '%0 results%'
          OR lower(coalesce(output_preview, '')) LIKE '%no results%'
          OR lower(coalesce(input_preview, '')) LIKE '%apply_patch%'
          OR lower(coalesce(input_preview, '')) LIKE '%git commit%'
          OR lower(coalesce(input_preview, '')) LIKE '%delete%'
          OR lower(coalesce(input_preview, '')) LIKE '%overwrite%'
          OR ${outputHasAnchor}
      ), anchor_neighborhoods AS (
        SELECT
          ordered.conversation_id,
          ordered.step_index,
          min(a.anchor_priority) AS nearest_anchor_priority,
          min(abs(a.step_index - ordered.step_index)) AS nearest_anchor_distance
        FROM ordered
        LEFT JOIN anchors a
          ON a.conversation_id = ordered.conversation_id
          AND ordered.step_index BETWEEN a.step_index - ${TRAJECTORY_ANCHOR_NEIGHBORHOOD}
            AND a.step_index + ${TRAJECTORY_ANCHOR_NEIGHBORHOOD}
        GROUP BY ordered.conversation_id, ordered.step_index
      ), scored AS (
        SELECT ordered.*, neighborhoods.nearest_anchor_priority, neighborhoods.nearest_anchor_distance
        FROM ordered
        JOIN anchor_neighborhoods neighborhoods
          ON neighborhoods.conversation_id = ordered.conversation_id
          AND neighborhoods.step_index = ordered.step_index
      ), sampled AS (
        SELECT
          *,
          row_number() OVER (
            PARTITION BY conversation_id
            ORDER BY
              CASE
                WHEN step_index <= ${TRAJECTORY_HEAD_STEP_LIMIT} THEN 0
                WHEN reverse_step_index <= ${TRAJECTORY_TAIL_STEP_LIMIT} THEN 1
                ELSE 2
              END,
              coalesce(nearest_anchor_priority, 99),
              coalesce(nearest_anchor_distance, 99),
              step_index ASC
          ) AS diagnostic_sample_rank
        FROM scored
        WHERE step_index <= ${TRAJECTORY_HEAD_STEP_LIMIT}
          OR reverse_step_index <= ${TRAJECTORY_TAIL_STEP_LIMIT}
          OR nearest_anchor_priority IS NOT NULL
      )
      SELECT *
      FROM sampled
      WHERE diagnostic_sample_rank <= ${clampLimit(TRAJECTORY_SAMPLE_STEP_LIMIT)}
      ORDER BY conversation_id ASC, step_index ASC
    `;
  }

  /**
   * Build the leading `WITH ...` clause exposing the window-scoped `SOURCE_SPANS`
   * CTE. For append-only tables the dedupe CTE is prepended so aggregates never
   * double-count re-ingested spans.
   */
  private withSourceSpans(projectId: string, window: ConversationEvidenceQueryWindow): SQL {
    const readTable = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    const eventDateRange = eventDateRangeFromMs(window.startMs, window.endMs);
    const ctes = appendOnlyTelemetryCtes(this.tableShape, [
      dedupedSpansCte({
        table: this.spansTable,
        projectId: projectId,
        ...(eventDateRange ? { eventDateRange } : {}),
        ...(window.conversationIds ? { conversationIds: window.conversationIds } : {}),
      }),
    ]);
    ctes.push(sql`
      ${SOURCE_SPANS} AS (
        SELECT *
        FROM ${readTable}
        WHERE ${sql.join(windowConditions(projectId, window, eventDateRange), sql` AND `)}
      )
    `);
    return sql`WITH ${sql.join(ctes, sql`, `)}`;
  }
}

export function createDuckDBConversationEvidenceQueryService(
  opts: DuckDBConversationEvidenceQueryServiceOptions,
): ConversationEvidenceQueryService {
  return new DuckDBConversationEvidenceQueryService(opts);
}

/** Project + time-window predicate; `project_id` is always first. */
function windowConditions(
  projectId: string,
  window: ConversationEvidenceQueryWindow,
  eventDateRange: EventDateRange,
): SQL[] {
  const conditions: SQL[] = [
    sql`project_id = ${projectId}`,
    sql`start_ms >= ${window.startMs}`,
    sql`start_ms <= ${window.endMs}`,
    sql`(scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE})`,
  ];
  if (eventDateRange.startDate) conditions.push(sql`event_date >= ${eventDateRange.startDate}`);
  if (eventDateRange.endDate) conditions.push(sql`event_date <= ${eventDateRange.endDate}`);
  const conversationFilter = conversationIdSubsetCondition(window.conversationIds);
  if (conversationFilter) conditions.push(conversationFilter);
  return conditions;
}

/** Bounded, distinct sample of trace ids for conversation activity. */
function sampleTraceIds(): SQL {
  return sql`list_slice(array_agg(DISTINCT trace_id), 1, ${SAMPLE_TRACE_LIMIT})`;
}

function conversationActivityFromRow(
  row: ConversationActivityRow,
  fallbackConversationId = '',
): ConversationActivity {
  return {
    conversationId: String(row.conversation_id || fallbackConversationId),
    firstActivityAt: numberCol(row, 'first_activity_at'),
    lastActivityAt: numberCol(row, 'last_activity_at'),
    traceCount: numberCol(row, 'trace_count'),
    sampleTraceIds: stringArray(row.sample_trace_ids),
  };
}

function traceIdSubsetCondition(traceIds: readonly string[] | undefined): SQL | null {
  const ids = [...new Set((traceIds ?? []).map((traceId) => traceId.trim()).filter(Boolean))];
  if (ids.length === 0) return null;
  return sql`trace_id IN (${sql.join(
    ids.map((traceId) => sql`${traceId}`),
    sql`, `,
  )})`;
}

function conversationIdSubsetCondition(conversationIds: readonly string[] | undefined): SQL | null {
  const ids = [
    ...new Set(
      (conversationIds ?? []).map((conversationId) => conversationId.trim()).filter(Boolean),
    ),
  ];
  if (ids.length === 0) return null;
  return sql`conversation_id IN (${sql.join(
    ids.map((conversationId) => sql`${conversationId}`),
    sql`, `,
  )})`;
}

function optionalWithCtes(ctes: readonly SQL[]): SQL {
  return ctes.length > 0 ? sql`WITH ${sql.join([...ctes], sql`, `)}` : sql``;
}

function normalizeConversationActivityCursor(
  value: ListConversationActivitiesOptions['cursor'],
): { lastActivityAt: number; conversationId: string } | null {
  if (!value) return null;
  const lastActivityAt = Number(value.lastActivityAt);
  const conversationId = value.conversationId.trim();
  if (!Number.isFinite(lastActivityAt) || !conversationId) return null;
  return { lastActivityAt, conversationId };
}
