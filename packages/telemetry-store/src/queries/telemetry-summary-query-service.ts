import { utf8ByteLength } from '@provon/telemetry-schema';
import {
  guardrailHitsFromEvents,
  isGuardrailPluginId,
} from '@provon/observability/guardrails/hits';
import { evaluateFilterState } from '@provon/observability/list-filter';
import { traceMatchesIssue } from '@provon/observability/trace-summary/issue-filter';
import { readTraceEvents } from '../traces/events.js';
import type {
  GuardrailStats,
  GuardrailStatsOptions,
  GuardrailQueryService,
} from '@provon/observability/guardrails/query-service';
import { guardrailHitCount } from './guardrail-hits.js';
import { sql, type SQL } from 'drizzle-orm';
import type {
  ConversationSummary,
  GetTraceStatsOptions,
  ListConversationOptions,
  ListObservedUserOptions,
  ListTraceOptions,
  TelemetrySummaryQueryService,
  ObservedUserSummary,
  TraceSummary,
  TraceStats,
} from '@provon/observability/trace-summary/query-service';
import {
  clampLimit,
  duckDbIdentifier,
  eventDateRangeFromMs,
  type EventDateRange,
} from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  DEDUPED_SPANS_TABLE,
  DEDUPED_TRACE_SUMMARIES_TABLE,
  dedupedTraceSummariesCte,
  appendOnlyTelemetryCtes,
  dedupedSpansCte,
  telemetryReadTable,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../schema/table-names.js';
import {
  buildConversationSummaryReadQuery,
  buildObservedUserSummaryReadQuery,
  buildTraceIssueCountsReadQuery,
  buildTraceSummaryReadQuery,
  buildTraceSummaryStatsReadQuery,
  conversationListCursorCondition,
  conversationSummaryRangeCondition,
  conversationSummaryFromProjectionRow,
  observedUserListCursorCondition,
  observedUserSummaryRangeCondition,
  observedUserSummaryFromProjectionRow,
  traceListCursorCondition,
  traceSummaryFromProjectionRow,
} from './summary-query-projections.js';
import { compileFilterStateToDuckDb } from './filter-compiler.js';
import {
  CONVERSATION_SPAN_IO_ANCHOR_GRAIN,
  traceIoAnchorRanks,
  traceIoAnchorRollups,
} from '../traces/trace-summary-selection-sql.js';
import {
  CONVERSATION_FILTER_COLUMN_SQL,
  USER_FILTER_COLUMN_SQL,
  duckDbTraceSpanSearchCondition,
  traceIdsCondition,
  traceSummaryFilters,
} from './trace-summary-query-filters.js';
import {
  duckDbTelemetrySqlDialect,
  telemetryArrayContains,
  type TelemetrySqlDialect,
} from '../sql/dialect.js';

export type TelemetrySummaryQuerySource = 'summaries' | 'append-only-spans';
const WORKFLOW_RUNTIME_SCOPE = sql.raw("'provon.workflow'");

export interface DuckDBTelemetrySummaryQueryServiceOptions {
  spansTable?: string;
  traceSummariesTable?: string;
  summaryTableShape?: TelemetryTableShape;
  querySource?: TelemetrySummaryQuerySource;
  sqlDialect?: TelemetrySqlDialect;
  executor: TelemetryQueryExecutor;
}

export class DuckDBTelemetrySummaryQueryService
  implements TelemetrySummaryQueryService, GuardrailQueryService
{
  private readonly executor: TelemetryQueryExecutor;
  private readonly spansTable: SQL;
  private readonly traceSummariesTable: SQL;
  private readonly querySource: TelemetrySummaryQuerySource;
  private readonly tableShape: TelemetryTableShape;
  private readonly summaryTableShape: TelemetryTableShape;
  private readonly sqlDialect: TelemetrySqlDialect;

  constructor(opts: DuckDBTelemetrySummaryQueryServiceOptions) {
    this.executor = opts.executor;
    this.querySource = opts.querySource ?? 'summaries';
    this.tableShape = this.querySource === 'append-only-spans' ? 'append-only' : 'unique-key';
    this.summaryTableShape = opts.summaryTableShape ?? 'unique-key';
    this.sqlDialect = opts.sqlDialect ?? duckDbTelemetrySqlDialect;
    this.spansTable = duckDbIdentifier(opts.spansTable ?? DEFAULT_SPANS_TABLE);
    this.traceSummariesTable = duckDbIdentifier(
      opts.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE,
    );
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  async listTraces(projectId: string, opts: ListTraceOptions = {}): Promise<TraceSummary[]> {
    if (this.querySource !== 'summaries') {
      if (opts.anchorWindow) {
        const traces = await this.readTraceRollups(projectId, {
          ...opts,
          anchorWindow: undefined,
          cursor: undefined,
          limit: undefined,
        });
        return anchorWindowRows(traces, opts.anchorWindow);
      }
      const traces = await this.readTraceRollups(projectId, opts);
      const afterCursor = traces.filter(
        (trace) =>
          !opts.cursor ||
          trace.started_at < opts.cursor.startedAt ||
          (trace.started_at === opts.cursor.startedAt && trace.trace_id < opts.cursor.traceId),
      );
      return afterCursor.slice(0, clampLimit(opts.limit));
    }

    const { rows } = await this.exec<Record<string, unknown>>(
      buildTraceSummaryReadQuery(
        {
          project: projectId,
          spansTable: this.spansTable,
          traceSummariesTable: this.traceSummariesTable,
          summaryTableShape: this.summaryTableShape,
          sqlDialect: this.sqlDialect,
        },
        opts,
      ),
    );
    return rows.map(traceSummaryFromProjectionRow);
  }

  async getGuardrailStats(projectId: string, opts: GuardrailStatsOptions): Promise<GuardrailStats> {
    const pluginIds = [...new Set(opts.pluginIds)];
    if (pluginIds.some((id) => !isGuardrailPluginId(id)))
      throw new Error('Invalid guardrail plugin id');
    if (pluginIds.length === 0) return { range: opts.range, rules: [] };
    if (this.querySource === 'append-only-spans') {
      const traces = await this.readTraceRollups(projectId, { range: opts.range });
      return {
        range: opts.range,
        rules: pluginIds.map((pluginId) => ({
          pluginId,
          hitCount: traces.reduce(
            (total, trace) => total + (trace.guardrail_hits[pluginId] ?? 0),
            0,
          ),
          traceCount: traces.filter((trace) => (trace.guardrail_hits[pluginId] ?? 0) > 0).length,
        })),
      };
    }
    const shape = this.summaryTableShape;
    const table = this.traceSummariesTable;
    const source = telemetryReadTable(shape, table, DEDUPED_TRACE_SUMMARIES_TABLE);
    const eventDateRange = eventDateRangeFromMs(opts.range.startMs, opts.range.endMs);
    const dedupe = dedupedTraceSummariesCte({ table, projectId, eventDateRange });
    const selects = pluginIds.map((pluginId) => {
      const count = guardrailHitCount(sql`guardrail_hits`, pluginId, this.sqlDialect);
      return sql`SELECT ${pluginId} AS plugin_id, coalesce(sum(hit_count), 0) AS hit_count,
        count(*) FILTER (WHERE hit_count > 0) AS trace_count
        FROM (SELECT trace_id, max(${count}) AS hit_count
          FROM scoped_hits GROUP BY trace_id) rule_traces`;
    });
    const { rows } = await this.exec(sql`WITH
      ${sql.join(
        [
          ...appendOnlyTelemetryCtes(shape, [dedupe]),
          sql`scoped_hits AS (
        SELECT trace_id, guardrail_hits FROM ${source}
        WHERE project_id = ${projectId} AND started_at >= ${opts.range.startMs} AND started_at <= ${opts.range.endMs}
          AND event_date >= ${eventDateRange.startDate} AND event_date <= ${eventDateRange.endDate}
      )`,
        ],
        sql`, `,
      )}
      ${sql.join(selects, sql` UNION ALL `)}`);
    return {
      range: opts.range,
      rules: rows.map((row) => ({
        pluginId: String(row['plugin_id']),
        hitCount: Number(row['hit_count'] ?? 0),
        traceCount: Number(row['trace_count'] ?? 0),
      })),
    };
  }

  async getTraceStats(projectId: string, opts: GetTraceStatsOptions): Promise<TraceStats> {
    if (this.querySource === 'append-only-spans') {
      // Read the whole query window once so view counts stay independent of the
      // selected issue; only the bucket series is narrowed afterwards.
      const traces = await this.readTraceRollups(projectId, { ...opts, issue: undefined });
      const bucketMs = normalizeStatsBucketMs(opts.bucketMs);
      const buckets = new Map<
        number,
        { bucket_start_ms: number; trace_count: number; error_trace_count: number }
      >();
      const issueCounts = { all: traces.length, errors: 0, guardrails: 0 };
      for (const trace of traces) {
        if (traceMatchesIssue(trace, 'errors')) issueCounts.errors += 1;
        if (traceMatchesIssue(trace, 'guardrails')) issueCounts.guardrails += 1;
        if (!traceMatchesIssue(trace, opts.issue)) continue;
        const start =
          opts.range.startMs +
          Math.floor((trace.started_at - opts.range.startMs) / bucketMs) * bucketMs;
        const bucket = buckets.get(start) ?? {
          bucket_start_ms: start,
          trace_count: 0,
          error_trace_count: 0,
        };
        bucket.trace_count++;
        if (trace.error_span_count > 0) bucket.error_trace_count++;
        buckets.set(start, bucket);
      }
      return {
        start_ms: opts.range.startMs,
        end_ms: opts.range.endMs,
        bucket_ms: bucketMs,
        buckets: [...buckets.values()].sort((a, b) => a.bucket_start_ms - b.bucket_start_ms),
        issue_counts: issueCounts,
      };
    }
    const source = {
      project: projectId,
      spansTable: this.spansTable,
      traceSummariesTable: this.traceSummariesTable,
      summaryTableShape: this.summaryTableShape,
      sqlDialect: this.sqlDialect,
    };
    const [bucketsResult, countsResult] = await Promise.all([
      this.exec<Record<string, unknown>>(buildTraceSummaryStatsReadQuery(source, opts)),
      this.exec<Record<string, unknown>>(buildTraceIssueCountsReadQuery(source, opts)),
    ]);
    const counts = countsResult.rows[0] ?? {};
    return {
      start_ms: opts.range.startMs,
      end_ms: opts.range.endMs,
      bucket_ms: normalizeStatsBucketMs(opts.bucketMs),
      buckets: bucketsResult.rows.map((row) => ({
        bucket_start_ms: Number(row['bucket_start_ms']),
        trace_count: Number(row['trace_count'] ?? 0),
        error_trace_count: Number(row['error_trace_count'] ?? 0),
      })),
      issue_counts: {
        all: Number(counts['all_count'] ?? 0),
        errors: Number(counts['error_count'] ?? 0),
        guardrails: Number(counts['guardrail_count'] ?? 0),
      },
    };
  }

  private async readTraceRollups(
    projectId: string,
    opts: ListTraceOptions,
  ): Promise<TraceSummary[]> {
    const guardrailFilters = opts.filters?.filter((filter) => filter.column === 'guardrail_rules');
    if (
      guardrailFilters?.some(
        (filter) => filter.type !== 'arrayOptions' || filter.value.length === 0,
      )
    )
      return [];
    const { rows } = await this.exec<Record<string, unknown>>(
      buildTraceSummaryReadQueryFromSpans({
        project: projectId,
        spansTable: this.spansTable,
        tableShape: this.tableShape,
        sqlDialect: this.sqlDialect,
        opts: {
          ...opts,
          cursor: undefined,
          limit: undefined,
          issue: opts.issue === 'guardrails' ? undefined : opts.issue,
          filters: opts.filters?.filter((filter) => filter.column !== 'guardrail_rules'),
        },
      }),
    );
    if (rows.length > 10_000)
      throw new Error('Direct trace query exceeds trace budget; narrow the range');
    let bytes = 0;
    return rows
      .map((row) => {
        bytes += utf8ByteLength(JSON.stringify(row['span_events']) ?? '');
        if (bytes > 16 * 1024 * 1024)
          throw new Error('Direct trace query exceeds event byte budget; narrow the range');
        const hits = guardrailHitsFromEvents(
          readTraceEvents(row['span_events'], row['span_count']),
        );
        return traceSummaryFromProjectionRow({ ...row, guardrail_hits: hits });
      })
      .filter(
        (trace) =>
          (opts.issue !== 'guardrails' || Object.keys(trace.guardrail_hits).length > 0) &&
          evaluateFilterState(guardrailFilters, () => Object.keys(trace.guardrail_hits)),
      );
  }

  async listConversations(
    projectId: string,
    opts: ListConversationOptions = {},
  ): Promise<ConversationSummary[]> {
    if (this.querySource !== 'summaries') {
      const { rows } = await this.exec<Record<string, unknown>>(
        buildConversationSummaryReadQueryFromSpans({
          project: projectId,
          spansTable: this.spansTable,
          tableShape: this.tableShape,
          opts,
          sqlDialect: this.sqlDialect,
        }),
      );
      return rows.map(conversationSummaryFromProjectionRow);
    }

    const { rows } = await this.exec<Record<string, unknown>>(
      buildConversationSummaryReadQuery(
        {
          project: projectId,
          spansTable: this.spansTable,
          traceSummariesTable: this.traceSummariesTable,
          summaryTableShape: this.summaryTableShape,
          sqlDialect: this.sqlDialect,
        },
        opts,
      ),
    );
    return rows.map(conversationSummaryFromProjectionRow);
  }

  async listUsers(
    projectId: string,
    opts: ListObservedUserOptions = {},
  ): Promise<ObservedUserSummary[]> {
    if (this.querySource !== 'summaries') {
      const { rows } = await this.exec<Record<string, unknown>>(
        buildObservedUserSummaryReadQueryFromSpans({
          project: projectId,
          spansTable: this.spansTable,
          tableShape: this.tableShape,
          opts,
          sqlDialect: this.sqlDialect,
        }),
      );
      return rows.map(observedUserSummaryFromProjectionRow);
    }

    const { rows } = await this.exec<Record<string, unknown>>(
      buildObservedUserSummaryReadQuery(
        {
          project: projectId,
          traceSummariesTable: this.traceSummariesTable,
          summaryTableShape: this.summaryTableShape,
          sqlDialect: this.sqlDialect,
        },
        opts,
      ),
    );
    return rows.map(observedUserSummaryFromProjectionRow);
  }
}

function buildTraceSummaryReadQueryFromSpans(input: {
  project: string;
  spansTable: SQL;
  tableShape: TelemetryTableShape;
  opts: ListTraceOptions;
  sqlDialect: TelemetrySqlDialect;
}): SQL {
  const opts = input.opts;
  const sourceTable = telemetryReadTable(input.tableShape, input.spansTable, DEDUPED_SPANS_TABLE);
  const eventDateRange = spanEventDateRange(opts.range);
  const sourceFilters: SQL[] = [
    sql`project_id = ${input.project}`,
    sql`scope_name IS DISTINCT FROM ${WORKFLOW_RUNTIME_SCOPE}`,
  ];
  sourceFilters.push(...spanRangeConditions(opts.range));
  const traceIdFilter = traceIdsCondition(opts.traceIds);
  if (traceIdFilter) sourceFilters.push(traceIdFilter);
  const conversationPrefilter = conversationTracePrefilter(
    opts.filters,
    input.project,
    input.spansTable,
  );
  if (conversationPrefilter) sourceFilters.push(conversationPrefilter);
  const traceSearch = duckDbTraceSpanSearchCondition(opts.query, opts.searchType);
  assertTraceSearchRange(traceSearch.hasSearch, opts.range);
  if (traceSearch.hasSearch) {
    sourceFilters.push(sql`trace_id IN (SELECT trace_id FROM matched_trace_ids)`);
  }
  const outputFilters = traceSummaryFilters(opts, input.sqlDialect);
  const cursorFilter = traceListCursorCondition(opts.cursor);
  if (cursorFilter) outputFilters.push(cursorFilter);
  const matchedTraceFilters: SQL[] = [
    sql`project_id = ${input.project}`,
    sql`scope_name IS DISTINCT FROM ${WORKFLOW_RUNTIME_SCOPE}`,
    ...spanRangeConditions(opts.range),
  ];

  const ctes: SQL[] = appendOnlyTelemetryCtes(input.tableShape, [
    dedupedSpansCte({
      table: input.spansTable,
      projectId: input.project,
      ...(eventDateRange ? { eventDateRange } : {}),
      ...(conversationPrefilter ? { traceFilter: conversationPrefilter } : {}),
    }),
  ]);
  if (traceSearch.hasSearch) {
    ctes.push(sql`
      matched_trace_ids AS (
        SELECT DISTINCT trace_id
        FROM ${sourceTable}
          WHERE ${sql.join(matchedTraceFilters, sql` AND `)}
          ${traceSearch.query}
      )
    `);
  }
  ctes.push(sql`
    ranked_spans AS (
      SELECT
        *,
        row_number() OVER (
          PARTITION BY project_id, trace_id
          ORDER BY start_ms ASC, span_id ASC
        ) AS __trace_first_rank,
        row_number() OVER (
          PARTITION BY project_id, trace_id
          ORDER BY CASE WHEN user_id IS NOT NULL AND user_id != '' THEN 1 ELSE 0 END DESC,
                   start_ms ASC, span_id ASC
        ) AS __trace_user_rank,
        row_number() OVER (
          PARTITION BY project_id, trace_id
          ORDER BY CASE WHEN user_hash IS NOT NULL AND user_hash != '' THEN 1 ELSE 0 END DESC,
                   start_ms ASC, span_id ASC
        ) AS __trace_user_hash_rank,
        row_number() OVER (
          PARTITION BY project_id, trace_id
          ORDER BY CASE WHEN conversation_id IS NOT NULL AND conversation_id != '' THEN 1 ELSE 0 END DESC,
                   start_ms ASC, span_id ASC
        ) AS __trace_conversation_rank,
        ${traceIoAnchorRanks()}
      FROM ${sourceTable}
      WHERE ${sql.join(sourceFilters, sql` AND `)}
    )
  `);
  ctes.push(sql`
    rollups AS (
      SELECT
        project_id,
        trace_id,
        min(event_date) AS event_date,
        max(CASE WHEN __trace_first_rank = 1 THEN span_id ELSE NULL END) AS root_span_id,
        max(CASE WHEN __trace_first_rank = 1 THEN name ELSE NULL END) AS root_span_name,
        min(start_ms) AS root_span_started_at,
        coalesce(least(min(start_ms), min(end_ms)), min(start_ms)) AS started_at,
        coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms)) AS finished_at,
        CASE
          WHEN coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms))
               >= coalesce(least(min(start_ms), min(end_ms)), min(start_ms))
          THEN coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms))
               - coalesce(least(min(start_ms), min(end_ms)), min(start_ms))
          ELSE NULL
        END AS duration_ms,
        count(*) AS span_count,
        count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) AS error_span_count,
        CASE WHEN count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) > 0 THEN 'ERROR' ELSE 'OK' END AS status,
        max(CASE WHEN __trace_user_rank = 1 AND user_id IS NOT NULL AND user_id != '' THEN user_id ELSE NULL END) AS user_id,
        max(CASE WHEN __trace_user_hash_rank = 1 AND user_hash IS NOT NULL AND user_hash != '' THEN user_hash ELSE NULL END) AS user_hash,
        max(CASE WHEN __trace_conversation_rank = 1 AND conversation_id IS NOT NULL AND conversation_id != '' THEN conversation_id ELSE NULL END) AS conversation_id,
        array_agg(DISTINCT coalesce(environment, 'default')) AS environments,
        array_agg(DISTINCT coalesce(span_type, 'trace')) AS types,
        array_agg(DISTINCT coalesce(response_model, request_model, 'unknown')) AS models,
        array_agg(DISTINCT provider_name) FILTER (WHERE provider_name IS NOT NULL AND provider_name != '') AS providers,
        array_agg(DISTINCT coalesce(agent_name, agent_id)) FILTER (WHERE coalesce(agent_name, agent_id) IS NOT NULL AND coalesce(agent_name, agent_id) != '') AS agents,
        array_agg(DISTINCT workflow_name) FILTER (WHERE workflow_name IS NOT NULL AND workflow_name != '') AS workflows,
        array_agg(events_json) AS span_events,
        sum(coalesce(input_tokens, 0)) AS input_tokens,
        sum(coalesce(output_tokens, 0)) AS output_tokens,
        sum(coalesce(reasoning_output_tokens, 0)) AS reasoning_output_tokens,
        sum(coalesce(cache_creation_input_tokens, 0)) AS cache_creation_input_tokens,
        sum(coalesce(cache_read_input_tokens, 0)) AS cache_read_input_tokens,
        sum(coalesce(total_cost_usd, 0)) AS total_cost_usd,
        ${traceIoAnchorRollups()},
        min(ingested_at) AS first_ingested_at,
        max(ingested_at) AS last_ingested_at,
        max(ingested_at) AS updated_at
      FROM ranked_spans
      GROUP BY project_id, trace_id
    )
  `);
  const source = sql`
    WITH ${sql.join(ctes, sql`, `)}
  `;
  return sql`
    ${source}
    SELECT *
    FROM rollups
    ${outputFilters.length > 0 ? sql`WHERE ${sql.join(outputFilters, sql` AND `)}` : sql``}
      ORDER BY started_at DESC, trace_id DESC
    LIMIT 10001
  `;
}

function normalizeStatsBucketMs(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/**
 * In-memory anchor window for the append-only-spans source, which already
 * rolls up the whole range before filtering. Mirrors the SQL window's
 * older/anchor/newer ordering so callers see one shape for both sources.
 */
function anchorWindowRows(
  traces: readonly TraceSummary[],
  window: NonNullable<ListTraceOptions['anchorWindow']>,
): TraceSummary[] {
  const anchor = traces.find((trace) => trace.trace_id === window.traceId);
  if (!anchor) return [];
  const older = traces
    .filter((trace) => isTraceBefore(trace, anchor))
    .sort(compareTracesNewestFirst)
    .slice(0, Math.max(0, window.olderLimit) + 1);
  const newer = traces
    .filter((trace) => isTraceAfter(trace, anchor))
    .sort(compareTracesOldestFirst)
    .slice(0, Math.max(0, window.newerLimit) + 1);
  return [...older, anchor, ...newer];
}

function isTraceBefore(
  trace: Pick<TraceSummary, 'started_at' | 'trace_id'>,
  anchor: Pick<TraceSummary, 'started_at' | 'trace_id'>,
): boolean {
  return (
    trace.started_at < anchor.started_at ||
    (trace.started_at === anchor.started_at && trace.trace_id < anchor.trace_id)
  );
}

function isTraceAfter(
  trace: Pick<TraceSummary, 'started_at' | 'trace_id'>,
  anchor: Pick<TraceSummary, 'started_at' | 'trace_id'>,
): boolean {
  return (
    trace.started_at > anchor.started_at ||
    (trace.started_at === anchor.started_at && trace.trace_id > anchor.trace_id)
  );
}

function compareTracesNewestFirst(left: TraceSummary, right: TraceSummary): number {
  return right.started_at - left.started_at || right.trace_id.localeCompare(left.trace_id);
}

function compareTracesOldestFirst(left: TraceSummary, right: TraceSummary): number {
  return left.started_at - right.started_at || left.trace_id.localeCompare(right.trace_id);
}

function buildConversationSummaryReadQueryFromSpans(input: {
  project: string;
  spansTable: SQL;
  tableShape: TelemetryTableShape;
  opts: ListConversationOptions;
  sqlDialect: TelemetrySqlDialect;
}): SQL {
  const opts = input.opts;
  const sourceTable = telemetryReadTable(input.tableShape, input.spansTable, DEDUPED_SPANS_TABLE);
  const eventDateRange = spanEventDateRange(opts.range);
  const sourceFilters: SQL[] = [
    sql`project_id = ${input.project}`,
    sql`conversation_id IS NOT NULL`,
    sql`conversation_id != ''`,
  ];
  sourceFilters.push(...spanRangeConditions(opts.range));
  const outputFilters: SQL[] = [];
  const rangeFilter = conversationSummaryRangeCondition(opts.range);
  if (rangeFilter) outputFilters.push(rangeFilter);
  if (opts.userId) {
    outputFilters.push(
      telemetryArrayContains(input.sqlDialect, sql`user_ids`, sql`${opts.userId}`),
    );
  }
  const search = opts.search?.trim();
  const spanSearch =
    search && opts.searchType && opts.searchType.length > 0
      ? duckDbTraceSpanSearchCondition(search, opts.searchType)
      : null;
  const hasTypedSearch = Boolean(spanSearch?.hasSearch);
  assertTraceSearchRange(hasTypedSearch, opts.range);
  const searchCtes: SQL[] = [];
  if (search && !hasTypedSearch) {
    outputFilters.push(sql`contains(lower(conversation_id), lower(${search}))`);
  }
  if (spanSearch && hasTypedSearch) {
    searchCtes.push(sql`
      matched_conversation_ids AS (
        SELECT DISTINCT conversation_id FROM ${sourceTable}
        WHERE ${sql.join(sourceFilters, sql` AND `)}
        ${spanSearch.query}
      )
    `);
    outputFilters.push(
      sql`conversation_id IN (SELECT conversation_id FROM matched_conversation_ids)`,
    );
  }
  if (opts.issue === 'errors') {
    outputFilters.push(sql`error_span_count > 0`);
  } else if (opts.issue === 'guardrails') {
    outputFilters.push(sql`conversation_id IN (
      SELECT conversation_id FROM ${sourceTable}
      WHERE ${sql.join(sourceFilters, sql` AND `)}
        AND contains(coalesce(events_json, ''), '"provon.guard.match"')
    )`);
  }
  const filterCondition = compileFilterStateToDuckDb(
    opts.filters,
    CONVERSATION_FILTER_COLUMN_SQL,
    input.sqlDialect,
  );
  if (filterCondition) outputFilters.push(filterCondition);
  const cursorFilter = conversationListCursorCondition(opts.cursor);
  if (cursorFilter) outputFilters.push(cursorFilter);

  const ctes: SQL[] = appendOnlyTelemetryCtes(input.tableShape, [
    dedupedSpansCte({
      table: input.spansTable,
      projectId: input.project,
      ...(eventDateRange ? { eventDateRange } : {}),
    }),
  ]);
  ctes.push(...searchCtes);
  ctes.push(sql`
    ranked_spans AS (
      SELECT
        *,
        row_number() OVER (
          PARTITION BY project_id, conversation_id
          ORDER BY CASE WHEN user_id IS NOT NULL AND user_id != '' THEN 1 ELSE 0 END DESC,
                   start_ms ASC, span_id ASC
        ) AS __conversation_user_rank,
        ${traceIoAnchorRanks(CONVERSATION_SPAN_IO_ANCHOR_GRAIN)}
      FROM ${sourceTable}
      WHERE ${sql.join(sourceFilters, sql` AND `)}
    )
  `);
  ctes.push(sql`
    conversation_rollups AS (
      SELECT
        conversation_id,
        min(event_date) AS event_date,
        coalesce(least(min(start_ms), min(end_ms)), min(start_ms)) AS started_at,
        coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms)) AS finished_at,
        CASE
          WHEN coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms))
               >= coalesce(least(min(start_ms), min(end_ms)), min(start_ms))
          THEN coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms))
               - coalesce(least(min(start_ms), min(end_ms)), min(start_ms))
          ELSE NULL
        END AS duration_ms,
        count(DISTINCT trace_id) AS trace_count,
        count(*) AS span_count,
        count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) AS error_span_count,
        CASE WHEN count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) > 0 THEN 'ERROR' ELSE 'OK' END AS status,
        max(CASE WHEN __conversation_user_rank = 1 AND user_id IS NOT NULL AND user_id != '' THEN user_id ELSE NULL END) AS primary_user_id,
        array_agg(DISTINCT user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '') AS user_ids,
        array_agg(DISTINCT coalesce(response_model, request_model, 'unknown')) AS models,
        sum(coalesce(input_tokens, 0)) AS input_tokens,
        sum(coalesce(output_tokens, 0)) AS output_tokens,
        sum(coalesce(reasoning_output_tokens, 0)) AS reasoning_output_tokens,
        sum(coalesce(cache_creation_input_tokens, 0)) AS cache_creation_input_tokens,
        sum(coalesce(cache_read_input_tokens, 0)) AS cache_read_input_tokens,
        sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) AS total_tokens,
        sum(coalesce(total_cost_usd, 0)) AS total_cost_usd,
        ${traceIoAnchorRollups()},
        min(ingested_at) AS first_ingested_at,
        max(ingested_at) AS last_ingested_at,
        max(ingested_at) AS updated_at
      FROM ranked_spans
      GROUP BY conversation_id
    )
  `);
  return sql`
    WITH ${sql.join(ctes, sql`, `)}
    SELECT *
    FROM conversation_rollups
    ${outputFilters.length > 0 ? sql`WHERE ${sql.join(outputFilters, sql` AND `)}` : sql``}
      ORDER BY started_at DESC, conversation_id DESC
    LIMIT ${clampLimit(opts.limit)}
  `;
}

function buildObservedUserSummaryReadQueryFromSpans(input: {
  project: string;
  spansTable: SQL;
  tableShape: TelemetryTableShape;
  opts: ListObservedUserOptions;
  sqlDialect: TelemetrySqlDialect;
}): SQL {
  const opts = input.opts;
  const sourceTable = telemetryReadTable(input.tableShape, input.spansTable, DEDUPED_SPANS_TABLE);
  const eventDateRange = spanEventDateRange(opts.range);
  const sourceFilters: SQL[] = [
    sql`project_id = ${input.project}`,
    sql`user_id IS NOT NULL`,
    sql`user_id != ''`,
  ];
  if (opts.userId?.trim()) {
    sourceFilters.push(sql`user_id = ${opts.userId.trim()}`);
  }
  sourceFilters.push(...spanRangeConditions(opts.range));
  const outputFilters: SQL[] = [];
  const rangeFilter = observedUserSummaryRangeCondition(opts.range);
  if (rangeFilter) outputFilters.push(rangeFilter);
  if (opts.search?.trim()) {
    outputFilters.push(sql`contains(lower(user_id), lower(${opts.search.trim()}))`);
  }
  const filterCondition = compileFilterStateToDuckDb(
    opts.filters,
    USER_FILTER_COLUMN_SQL,
    input.sqlDialect,
  );
  if (filterCondition) outputFilters.push(filterCondition);
  const cursorFilter = observedUserListCursorCondition(opts.cursor);
  if (cursorFilter) outputFilters.push(cursorFilter);

  const ctes: SQL[] = appendOnlyTelemetryCtes(input.tableShape, [
    dedupedSpansCte({
      table: input.spansTable,
      projectId: input.project,
      ...(eventDateRange ? { eventDateRange } : {}),
    }),
  ]);
  ctes.push(sql`
    ranked_spans AS (
      SELECT
        *,
        row_number() OVER (
          PARTITION BY project_id, user_id
          ORDER BY CASE WHEN user_hash IS NOT NULL AND user_hash != '' THEN 1 ELSE 0 END DESC,
                   start_ms ASC, span_id ASC
        ) AS __user_hash_rank
      FROM ${sourceTable}
      WHERE ${sql.join(sourceFilters, sql` AND `)}
    )
  `);
  ctes.push(sql`
    user_rollups AS (
      SELECT
        user_id,
        max(event_date) AS event_date,
        max(CASE WHEN __user_hash_rank = 1 AND user_hash IS NOT NULL AND user_hash != '' THEN user_hash ELSE NULL END) AS user_hash,
        min(start_ms) AS first_seen_at,
        max(end_ms) AS last_seen_at,
        count(DISTINCT trace_id) AS trace_count,
        count(DISTINCT conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '') AS conversation_count,
        count(*) AS span_count,
        count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) AS error_span_count,
        CASE WHEN count(*) FILTER (WHERE status = 'ERROR' OR error_type IS NOT NULL) > 0 THEN 'ERROR' ELSE 'OK' END AS status,
        array_agg(DISTINCT coalesce(environment, 'default')) AS environments,
        array_agg(DISTINCT coalesce(response_model, request_model, 'unknown')) AS models,
        sum(coalesce(input_tokens, 0)) AS input_tokens,
        sum(coalesce(output_tokens, 0)) AS output_tokens,
        sum(coalesce(reasoning_output_tokens, 0)) AS reasoning_output_tokens,
        sum(coalesce(cache_creation_input_tokens, 0)) AS cache_creation_input_tokens,
        sum(coalesce(cache_read_input_tokens, 0)) AS cache_read_input_tokens,
        sum(coalesce(total_cost_usd, 0)) AS total_cost_usd,
        min(ingested_at) AS first_ingested_at,
        max(ingested_at) AS last_ingested_at,
        max(ingested_at) AS updated_at
      FROM ranked_spans
      GROUP BY user_id
    )
  `);
  return sql`
    WITH ${sql.join(ctes, sql`, `)}
    SELECT *
    FROM user_rollups
    ${outputFilters.length > 0 ? sql`WHERE ${sql.join(outputFilters, sql` AND `)}` : sql``}
      ORDER BY last_seen_at DESC, user_id DESC
    LIMIT ${clampLimit(opts.limit)}
  `;
}

/**
 * Restricts the scanned spans to traces selected by a positive conversation
 * filter.
 *
 * A trace rollup elects its conversation id from one of its spans, so a trace
 * whose rolled-up conversation matches a positive filter always has a span with
 * that value. Pushing that trace selection into the span scan keeps
 * conversation-scoped reads (session detail, unanchored trajectory pages) from
 * aggregating every trace in the project when no time range narrows the query;
 * the outer rollup filter still applies the exact predicate, so the prefilter
 * only needs to be a superset.
 */
function conversationTracePrefilter(
  filters: ListTraceOptions['filters'],
  project: string,
  spansTable: SQL,
): SQL | null {
  const conversationIds = new Set<string>();
  for (const condition of filters ?? []) {
    if (condition.column !== 'conversationId' && condition.column !== 'conversation_id') continue;
    if (condition.type === 'stringOptions' && condition.operator === 'any of') {
      for (const value of condition.value) if (value) conversationIds.add(value);
    } else if (condition.type === 'string' && condition.operator === '=' && condition.value) {
      conversationIds.add(condition.value);
    }
  }
  if (conversationIds.size === 0) return null;
  const values = sql.join(
    [...conversationIds].map((value) => sql`${value}`),
    sql`, `,
  );
  return sql`trace_id IN (
    SELECT DISTINCT trace_id
    FROM ${spansTable}
    WHERE project_id = ${project}
      AND scope_name IS DISTINCT FROM ${WORKFLOW_RUNTIME_SCOPE}
      AND conversation_id IN (${values})
  )`;
}

function spanRangeConditions(range: ListTraceOptions['range']): SQL[] {
  if (!range) return [];
  const conditions: SQL[] = [sql`start_ms >= ${range.startMs}`, sql`start_ms <= ${range.endMs}`];
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  if (eventDateRange.startDate) conditions.push(sql`event_date >= ${eventDateRange.startDate}`);
  if (eventDateRange.endDate) conditions.push(sql`event_date <= ${eventDateRange.endDate}`);
  return conditions;
}

function spanEventDateRange(range: ListTraceOptions['range']): EventDateRange | undefined {
  return range ? eventDateRangeFromMs(range.startMs, range.endMs) : undefined;
}

function assertTraceSearchRange(hasSearch: boolean, range: ListTraceOptions['range']): void {
  if (!hasSearch || range) return;
  throw new Error('Trace search requires an explicit time range');
}

export function createDuckDBTelemetrySummaryQueryService(
  opts: DuckDBTelemetrySummaryQueryServiceOptions,
): TelemetrySummaryQueryService & GuardrailQueryService {
  return new DuckDBTelemetrySummaryQueryService(opts);
}
