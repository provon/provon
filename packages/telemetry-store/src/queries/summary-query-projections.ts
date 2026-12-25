import { mergeGuardrailHits } from '@provon/observability/guardrails/hits';
import { sql, type SQL } from 'drizzle-orm';
import { totalTokensFromOtelUsage } from '@provon/observability/token-usage';
import type {
  ConversationSummary,
  ListConversationOptions,
  ListObservedUserOptions,
  ListTraceOptions,
  GetTraceStatsOptions,
  ObservedUserSummary,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';
import {
  clampLimit,
  eventDateRangeFromMs,
  nullableNumber,
  nullableString,
  numberCol,
  stringArray,
} from '../duckdb/sql.js';
import { compileFilterStateToDuckDb } from './filter-compiler.js';
import {
  CONVERSATION_SUMMARY_IO_ANCHOR_GRAIN,
  traceIoAnchorColumns,
  traceIoAnchorRanks,
  traceIoAnchorRollups,
} from '../traces/trace-summary-selection-sql.js';
import {
  CONVERSATION_FILTER_COLUMN_SQL,
  USER_FILTER_COLUMN_SQL,
  duckDbTraceSummarySearchCondition,
  traceErrorCondition,
  traceGuardrailCondition,
  traceIdsCondition,
  traceSummaryFilters,
} from './trace-summary-query-filters.js';
import {
  DEDUPED_TRACE_SUMMARIES_TABLE,
  appendOnlyTelemetryCtes,
  dedupedTraceSummariesCte,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import {
  duckDbTelemetrySqlDialect,
  telemetryArrayContains,
  type TelemetrySqlDialect,
} from '../sql/dialect.js';

interface TraceSummaryReadSource {
  project: string;
  spansTable: SQL;
  traceSummariesTable: SQL;
  summaryTableShape?: TelemetryTableShape;
  sqlDialect?: TelemetrySqlDialect;
}

interface ConversationSummaryReadSource {
  project: string;
  spansTable: SQL;
  traceSummariesTable: SQL;
  summaryTableShape?: TelemetryTableShape;
  sqlDialect?: TelemetrySqlDialect;
}

interface ObservedUserSummaryReadSource {
  project: string;
  traceSummariesTable: SQL;
  summaryTableShape?: TelemetryTableShape;
  sqlDialect?: TelemetrySqlDialect;
}

export function buildTraceSummaryReadQuery(
  source: TraceSummaryReadSource,
  opts: ListTraceOptions = {},
): SQL {
  const dialect = source.sqlDialect ?? duckDbTelemetrySqlDialect;
  const summaryTableShape = source.summaryTableShape ?? 'unique-key';
  const summarySourceTable = telemetryReadTable(
    summaryTableShape,
    source.traceSummariesTable,
    DEDUPED_TRACE_SUMMARIES_TABLE,
  );
  const filters = traceSummaryFilters(opts, dialect);
  const traceIdFilter = traceIdsCondition(opts.traceIds);
  if (traceIdFilter) filters.push(traceIdFilter);
  const cursorFilter = traceListCursorCondition(opts.cursor);
  if (cursorFilter) filters.push(cursorFilter);
  const filterSql = filters.length > 0 ? sql`AND ${sql.join(filters, sql` AND `)}` : sql``;
  const traceSearch = duckDbTraceSummarySearchCondition(opts.query, opts.searchType);
  assertTraceSearchRange(traceSearch.hasSearch, opts.range);
  const matchedTraceFilters = aliasedSpanSearchSourceFilters(source.project, opts.range);
  const eventDateRange = summaryEventDateRange(opts.range);
  const ctes: SQL[] = [
    ...appendOnlyTelemetryCtes(summaryTableShape, [
      dedupedTraceSummariesCte({
        table: source.traceSummariesTable,
        projectId: source.project,
        ...(eventDateRange ? { eventDateRange } : {}),
        ...(opts.traceIds ? { traceIds: opts.traceIds } : {}),
      }),
    ]),
  ];
  if (traceSearch.spanQuery) {
    ctes.push(sql`
      matched_trace_ids AS (
        SELECT DISTINCT s.trace_id
        FROM ${source.spansTable} AS s
          WHERE ${sql.join(matchedTraceFilters, sql` AND `)}
          ${traceSearch.spanQuery}
      )
    `);
  }
  const searchFilters: SQL[] = [];
  if (traceSearch.summaryQuery) searchFilters.push(traceSearch.summaryQuery);
  if (traceSearch.spanQuery) {
    searchFilters.push(sql`trace_id IN (SELECT trace_id FROM matched_trace_ids)`);
  }
  const searchFilter =
    searchFilters.length > 0 ? sql`AND (${sql.join(searchFilters, sql` OR `)})` : sql``;
  ctes.push(sql`
    filtered_trace_summaries AS (
      SELECT *
      FROM ${summarySourceTable}
      WHERE project_id = ${source.project}
        ${filterSql}
        ${searchFilter}
    )
  `);
  const summaryProjection = sql`
    trace_id,
    root_span_id,
    root_span_name,
    root_span_started_at,
    started_at,
    finished_at,
    duration_ms,
    span_count,
    error_span_count,
    status,
    user_id,
    user_hash,
    conversation_id,
    environments,
    types,
    models,
    providers,
    agents,
    workflows,
    guardrail_hits,
    input_tokens,
    output_tokens,
    reasoning_output_tokens,
    cache_creation_input_tokens,
    cache_read_input_tokens,
    total_cost_usd,
    ${traceIoAnchorColumns()},
    first_ingested_at,
    last_ingested_at,
    updated_at
  `;

  if (opts.anchorWindow) {
    const { startedAt, traceId, olderLimit, newerLimit } = opts.anchorWindow;
    const windowCtes: SQL[] = [...ctes];
    const branches: SQL[] = [];
    if (olderLimit > 0) {
      windowCtes.push(sql`
        older_window AS (
          SELECT ${summaryProjection}
          FROM filtered_trace_summaries
          WHERE (started_at < ${startedAt} OR (started_at = ${startedAt} AND trace_id < ${traceId}))
          ORDER BY started_at DESC, trace_id DESC
          LIMIT ${clampLimit(olderLimit + 1)}
        )
      `);
      branches.push(sql`SELECT * FROM older_window`);
    }
    windowCtes.push(sql`
      anchor_window AS (
        SELECT ${summaryProjection}
        FROM filtered_trace_summaries
        WHERE trace_id = ${traceId}
        LIMIT 1
      )
    `);
    branches.push(sql`SELECT * FROM anchor_window`);
    if (newerLimit > 0) {
      windowCtes.push(sql`
        newer_window AS (
          SELECT ${summaryProjection}
          FROM filtered_trace_summaries
          WHERE (started_at > ${startedAt} OR (started_at = ${startedAt} AND trace_id > ${traceId}))
          ORDER BY started_at ASC, trace_id ASC
          LIMIT ${clampLimit(newerLimit + 1)}
        )
      `);
      branches.push(sql`SELECT * FROM newer_window`);
    }
    return sql`
      ${telemetryWithClause(windowCtes)}
      ${sql.join(branches, sql` UNION ALL `)}
      ORDER BY started_at DESC, trace_id DESC
    `;
  }

  return sql`
    ${telemetryWithClause(ctes)}
    SELECT
      ${summaryProjection}
    FROM filtered_trace_summaries
      ORDER BY started_at DESC, trace_id DESC
    LIMIT ${clampLimit(opts.limit)}
  `;
}

export function buildTraceSummaryStatsReadQuery(
  source: TraceSummaryReadSource,
  opts: GetTraceStatsOptions,
): SQL {
  const dialect = source.sqlDialect ?? duckDbTelemetrySqlDialect;
  const summaryTableShape = source.summaryTableShape ?? 'unique-key';
  const summarySourceTable = telemetryReadTable(
    summaryTableShape,
    source.traceSummariesTable,
    DEDUPED_TRACE_SUMMARIES_TABLE,
  );
  const filters = traceSummaryFilters(opts, dialect);
  const filterSql = filters.length > 0 ? sql`AND ${sql.join(filters, sql` AND `)}` : sql``;
  const traceSearch = duckDbTraceSummarySearchCondition(opts.query, opts.searchType);
  assertTraceSearchRange(traceSearch.hasSearch, opts.range);
  const matchedTraceFilters = aliasedSpanSearchSourceFilters(source.project, opts.range);
  const eventDateRange = summaryEventDateRange(opts.range);
  const ctes: SQL[] = [
    ...appendOnlyTelemetryCtes(summaryTableShape, [
      dedupedTraceSummariesCte({
        table: source.traceSummariesTable,
        projectId: source.project,
        ...(eventDateRange ? { eventDateRange } : {}),
        ...(opts.traceIds ? { traceIds: opts.traceIds } : {}),
      }),
    ]),
  ];
  if (traceSearch.spanQuery) {
    ctes.push(sql`
      matched_trace_ids AS (
        SELECT DISTINCT s.trace_id
        FROM ${source.spansTable} AS s
        WHERE ${sql.join(matchedTraceFilters, sql` AND `)}
          ${traceSearch.spanQuery}
      )
    `);
  }
  const searchFilters: SQL[] = [];
  if (traceSearch.summaryQuery) searchFilters.push(traceSearch.summaryQuery);
  if (traceSearch.spanQuery) {
    searchFilters.push(sql`trace_id IN (SELECT trace_id FROM matched_trace_ids)`);
  }
  const searchFilter =
    searchFilters.length > 0 ? sql`AND (${sql.join(searchFilters, sql` OR `)})` : sql``;
  const bucketMs = normalizeStatsBucketMs(opts.bucketMs);
  const statsTraceIdCondition = traceIdsCondition(opts.traceIds);
  const statsTraceIdFilter = statsTraceIdCondition ? sql`AND ${statsTraceIdCondition}` : sql``;
  return sql`
    ${telemetryWithClause(ctes)}
    SELECT
      ${opts.range.startMs} +
        floor((started_at - ${opts.range.startMs}) / ${bucketMs}) * ${bucketMs}
        AS bucket_start_ms,
      count(*) AS trace_count,
      count(*) FILTER (WHERE ${traceErrorCondition}) AS error_trace_count
    FROM ${summarySourceTable}
    WHERE project_id = ${source.project}
      ${filterSql}
      ${searchFilter}
      ${statsTraceIdFilter}
    GROUP BY bucket_start_ms
    ORDER BY bucket_start_ms ASC
  `;
}

/**
 * Counts for the preset issue views across the whole query window.
 *
 * The `issue` option only scopes the volume series; a view badge must not
 * depend on which view is selected, otherwise `All` collapses into the
 * current view's total.
 */
export function buildTraceIssueCountsReadQuery(
  source: TraceSummaryReadSource,
  opts: GetTraceStatsOptions,
): SQL {
  const dialect = source.sqlDialect ?? duckDbTelemetrySqlDialect;
  const summaryTableShape = source.summaryTableShape ?? 'unique-key';
  const summarySourceTable = telemetryReadTable(
    summaryTableShape,
    source.traceSummariesTable,
    DEDUPED_TRACE_SUMMARIES_TABLE,
  );
  const filters = traceSummaryFilters({ ...opts, issue: undefined }, dialect);
  const filterSql = filters.length > 0 ? sql`AND ${sql.join(filters, sql` AND `)}` : sql``;
  const traceSearch = duckDbTraceSummarySearchCondition(opts.query, opts.searchType);
  assertTraceSearchRange(traceSearch.hasSearch, opts.range);
  const matchedTraceFilters = aliasedSpanSearchSourceFilters(source.project, opts.range);
  const eventDateRange = summaryEventDateRange(opts.range);
  const ctes: SQL[] = [
    ...appendOnlyTelemetryCtes(summaryTableShape, [
      dedupedTraceSummariesCte({
        table: source.traceSummariesTable,
        projectId: source.project,
        ...(eventDateRange ? { eventDateRange } : {}),
        ...(opts.traceIds ? { traceIds: opts.traceIds } : {}),
      }),
    ]),
  ];
  if (traceSearch.spanQuery) {
    ctes.push(sql`
      matched_trace_ids AS (
        SELECT DISTINCT s.trace_id
        FROM ${source.spansTable} AS s
        WHERE ${sql.join(matchedTraceFilters, sql` AND `)}
          ${traceSearch.spanQuery}
      )
    `);
  }
  const searchFilters: SQL[] = [];
  if (traceSearch.summaryQuery) searchFilters.push(traceSearch.summaryQuery);
  if (traceSearch.spanQuery) {
    searchFilters.push(sql`trace_id IN (SELECT trace_id FROM matched_trace_ids)`);
  }
  const searchFilter =
    searchFilters.length > 0 ? sql`AND (${sql.join(searchFilters, sql` OR `)})` : sql``;
  const traceIdCondition = traceIdsCondition(opts.traceIds);
  const traceIdFilter = traceIdCondition ? sql`AND ${traceIdCondition}` : sql``;
  return sql`
    ${telemetryWithClause(ctes)}
    SELECT
      count(*) AS all_count,
      count(*) FILTER (WHERE ${traceErrorCondition}) AS error_count,
      count(*) FILTER (WHERE ${traceGuardrailCondition(dialect)}) AS guardrail_count
    FROM ${summarySourceTable}
    WHERE project_id = ${source.project}
      ${filterSql}
      ${searchFilter}
      ${traceIdFilter}
  `;
}

export function buildConversationSummaryReadQuery(
  source: ConversationSummaryReadSource,
  opts: ListConversationOptions = {},
): SQL {
  const dialect = source.sqlDialect ?? duckDbTelemetrySqlDialect;
  const summaryTableShape = source.summaryTableShape ?? 'unique-key';
  const summarySourceTable = telemetryReadTable(
    summaryTableShape,
    source.traceSummariesTable,
    DEDUPED_TRACE_SUMMARIES_TABLE,
  );
  const userFilter = opts.userId
    ? sql`AND ${telemetryArrayContains(dialect, sql`user_ids`, sql`${opts.userId}`)}`
    : sql``;
  const rangeFilter = conversationRollupRangeCondition(opts.range);
  const eventDateRange = summaryEventDateRange(opts.range);
  const rangeFilterSql = rangeFilter ? sql`AND ${rangeFilter}` : sql``;
  const sourceRangeSql = traceSummarySourceRangeCondition(opts.range);
  const userIdsExpression = conversationUserIdsRollupExpression(dialect);
  const modelsExpression = traceSummaryArrayRollupExpression(dialect, sql`models`);
  const columnFilter = compileFilterStateToDuckDb(
    opts.filters,
    CONVERSATION_FILTER_COLUMN_SQL,
    dialect,
  );
  const columnFilterSql = columnFilter ? sql`AND ${columnFilter}` : sql``;
  const cursorFilter = conversationListCursorCondition(opts.cursor);
  const cursorFilterSql = cursorFilter ? sql`AND ${cursorFilter}` : sql``;
  const search = opts.search?.trim();
  const typedSearch =
    search && opts.searchType && opts.searchType.length > 0
      ? duckDbTraceSummarySearchCondition(search, opts.searchType)
      : null;
  const hasTypedSearch = Boolean(typedSearch?.hasSearch);
  assertTraceSearchRange(hasTypedSearch, opts.range);
  const searchCtes: SQL[] = [];
  let searchFilterSql = search
    ? sql`AND contains(lower(conversation_id), lower(${search}))`
    : sql``;
  if (typedSearch && hasTypedSearch) {
    if (typedSearch.spanQuery) {
      searchCtes.push(sql`
        matched_trace_ids AS (
          SELECT DISTINCT s.trace_id
          FROM ${source.spansTable} AS s
            WHERE ${sql.join(aliasedSpanSearchSourceFilters(source.project, opts.range), sql` AND `)}
            ${typedSearch.spanQuery}
        )
      `);
    }
    const matchedFilters: SQL[] = [];
    if (typedSearch.summaryQuery) matchedFilters.push(typedSearch.summaryQuery);
    if (typedSearch.spanQuery) {
      matchedFilters.push(sql`trace_id IN (SELECT trace_id FROM matched_trace_ids)`);
    }
    searchCtes.push(sql`
      matched_conversation_ids AS (
        SELECT DISTINCT conversation_id
        FROM ${summarySourceTable}
        WHERE project_id = ${source.project}
          AND conversation_id IS NOT NULL
          AND conversation_id != ''
          ${sourceRangeSql}
          AND (${sql.join(matchedFilters, sql` OR `)})
      )
    `);
    searchFilterSql = sql`AND conversation_id IN (SELECT conversation_id FROM matched_conversation_ids)`;
  }
  const issueFilterSql =
    opts.issue === 'errors'
      ? sql`AND error_span_count > 0`
      : opts.issue === 'guardrails'
        ? sql`AND conversation_id IN (
            SELECT conversation_id FROM ${summarySourceTable}
            WHERE project_id = ${source.project}
              AND conversation_id IS NOT NULL
              AND conversation_id != ''
              ${sourceRangeSql}
              AND ${traceGuardrailCondition(dialect)}
          )`
        : sql``;

  return sql`
    ${telemetryWithClause([
      ...appendOnlyTelemetryCtes(summaryTableShape, [
        dedupedTraceSummariesCte({
          table: source.traceSummariesTable,
          projectId: source.project,
          ...(eventDateRange ? { eventDateRange } : {}),
        }),
      ]),
      ...searchCtes,
      sql`conversation_rollups AS (
        SELECT
          conversation_id,
          min(started_at) AS started_at,
          max(finished_at) AS finished_at,
          CASE
            WHEN max(finished_at) >= min(started_at) THEN max(finished_at) - min(started_at)
            ELSE NULL
          END AS duration_ms,
          count(*) AS trace_count,
          sum(span_count) AS span_count,
          sum(error_span_count) AS error_span_count,
          CASE WHEN sum(error_span_count) > 0 THEN 'ERROR' ELSE 'OK' END AS status,
          min(user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '') AS primary_user_id,
          ${userIdsExpression} AS user_ids,
          ${modelsExpression} AS models,
          sum(input_tokens) AS input_tokens,
          sum(output_tokens) AS output_tokens,
          sum(reasoning_output_tokens) AS reasoning_output_tokens,
          sum(cache_creation_input_tokens) AS cache_creation_input_tokens,
          sum(cache_read_input_tokens) AS cache_read_input_tokens,
          sum(input_tokens + output_tokens) AS total_tokens,
          sum(total_cost_usd) AS total_cost_usd,
          ${traceIoAnchorRollups()},
          min(first_ingested_at) AS first_ingested_at,
          max(last_ingested_at) AS last_ingested_at,
          max(updated_at) AS updated_at
        FROM (
          SELECT
            *,
            ${traceIoAnchorRanks(CONVERSATION_SUMMARY_IO_ANCHOR_GRAIN)}
          FROM ${summarySourceTable}
          WHERE project_id = ${source.project}
            AND conversation_id IS NOT NULL
            AND conversation_id != ''
            ${sourceRangeSql}
        ) ranked_conversation_summaries
        GROUP BY conversation_id
      )`,
    ])}
    SELECT
      conversation_id,
      started_at,
      finished_at,
      duration_ms,
      trace_count,
      span_count,
      error_span_count,
      status,
      primary_user_id,
      user_ids,
      models,
      input_tokens,
      output_tokens,
      reasoning_output_tokens,
      cache_creation_input_tokens,
      cache_read_input_tokens,
      total_cost_usd,
      ${traceIoAnchorColumns()},
      first_ingested_at,
      last_ingested_at,
      updated_at
    FROM conversation_rollups
    WHERE TRUE
      ${rangeFilterSql}
      ${userFilter}
      ${columnFilterSql}
      ${cursorFilterSql}
      ${searchFilterSql}
      ${issueFilterSql}
      ORDER BY started_at DESC, conversation_id DESC
    LIMIT ${clampLimit(opts.limit)}
  `;
}

export function buildObservedUserSummaryReadQuery(
  source: ObservedUserSummaryReadSource,
  opts: ListObservedUserOptions = {},
): SQL {
  const dialect = source.sqlDialect ?? duckDbTelemetrySqlDialect;
  const summaryTableShape = source.summaryTableShape ?? 'unique-key';
  const summarySourceTable = telemetryReadTable(
    summaryTableShape,
    source.traceSummariesTable,
    DEDUPED_TRACE_SUMMARIES_TABLE,
  );
  const rangeFilter = observedUserRollupRangeCondition(opts.range);
  const eventDateRange = summaryEventDateRange(opts.range);
  const rangeFilterSql = rangeFilter ? sql`AND ${rangeFilter}` : sql``;
  const sourceRangeSql = traceSummarySourceRangeCondition(opts.range);
  const userId = opts.userId?.trim();
  const sourceUserSql = userId ? sql`AND user_id = ${userId}` : sql``;
  const environmentsExpression = traceSummaryArrayRollupExpression(dialect, sql`environments`);
  const modelsExpression = traceSummaryArrayRollupExpression(dialect, sql`models`);
  const columnFilter = compileFilterStateToDuckDb(opts.filters, USER_FILTER_COLUMN_SQL, dialect);
  const columnFilterSql = columnFilter ? sql`AND ${columnFilter}` : sql``;
  const cursorFilter = observedUserListCursorCondition(opts.cursor);
  const cursorFilterSql = cursorFilter ? sql`AND ${cursorFilter}` : sql``;
  const search = opts.search?.trim();
  const searchFilterSql = search ? sql`AND contains(lower(user_id), lower(${search}))` : sql``;
  return sql`
    ${telemetryWithClause([
      ...appendOnlyTelemetryCtes(summaryTableShape, [
        dedupedTraceSummariesCte({
          table: source.traceSummariesTable,
          projectId: source.project,
          ...(eventDateRange ? { eventDateRange } : {}),
        }),
      ]),
      sql`user_rollups AS (
        SELECT
          user_id,
          min(user_hash) FILTER (WHERE user_hash IS NOT NULL AND user_hash != '') AS user_hash,
          min(started_at) AS first_seen_at,
          max(started_at) AS last_seen_at,
          count(*) AS trace_count,
          count(DISTINCT conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '') AS conversation_count,
          sum(span_count) AS span_count,
          sum(error_span_count) AS error_span_count,
          CASE WHEN sum(error_span_count) > 0 THEN 'ERROR' ELSE 'OK' END AS status,
          ${environmentsExpression} AS environments,
          ${modelsExpression} AS models,
          sum(input_tokens) AS input_tokens,
          sum(output_tokens) AS output_tokens,
          sum(reasoning_output_tokens) AS reasoning_output_tokens,
          sum(cache_creation_input_tokens) AS cache_creation_input_tokens,
          sum(cache_read_input_tokens) AS cache_read_input_tokens,
          sum(total_cost_usd) AS total_cost_usd,
          min(first_ingested_at) AS first_ingested_at,
          max(last_ingested_at) AS last_ingested_at,
          max(updated_at) AS updated_at
        FROM ${summarySourceTable}
        WHERE project_id = ${source.project}
          AND user_id IS NOT NULL
          AND user_id != ''
          ${sourceRangeSql}
          ${sourceUserSql}
        GROUP BY user_id
      )`,
    ])}
    SELECT
      user_id,
      user_hash,
      first_seen_at,
      last_seen_at,
      trace_count,
      conversation_count,
      span_count,
      error_span_count,
      status,
      environments,
      models,
      input_tokens,
      output_tokens,
      reasoning_output_tokens,
      cache_creation_input_tokens,
      cache_read_input_tokens,
      total_cost_usd,
      first_ingested_at,
      last_ingested_at,
      updated_at
    FROM user_rollups
    WHERE TRUE
      ${rangeFilterSql}
      ${columnFilterSql}
      ${cursorFilterSql}
      ${searchFilterSql}
      ORDER BY last_seen_at DESC, user_id DESC
    LIMIT ${clampLimit(opts.limit)}
  `;
}

export function traceSummaryFromProjectionRow(row: Record<string, unknown>): TraceSummary {
  const totals = tokenTotalsFromProjectionRow(row);
  return {
    trace_id: String(row['trace_id']),
    root_span_id: nullableString(row['root_span_id']),
    root_span_name: String(row['root_span_name'] ?? ''),
    root_span_started_at: nullableNumber(row['root_span_started_at']),
    started_at: numberCol(row, 'started_at'),
    finished_at: nullableNumber(row['finished_at']),
    duration_ms: nullableNumber(row['duration_ms']),
    span_count: numberCol(row, 'span_count'),
    error_span_count: numberCol(row, 'error_span_count'),
    status: String(row['status'] ?? 'UNSET'),
    user_id: nullableString(row['user_id']),
    user_hash: nullableString(row['user_hash']),
    conversation_id: nullableString(row['conversation_id']),
    environments: stringArray(row['environments']),
    types: stringArray(row['types']),
    models: stringArray(row['models']),
    providers: stringArray(row['providers']),
    agents: stringArray(row['agents']),
    workflows: stringArray(row['workflows']),
    guardrail_hits: mergeGuardrailHits(row['guardrail_hits']),
    ...totals,
    ...traceIoFromProjectionRow(row),
    first_ingested_at: numberCol(row, 'first_ingested_at'),
    last_ingested_at: numberCol(row, 'last_ingested_at'),
    updated_at: numberCol(row, 'updated_at'),
  };
}

export function conversationSummaryFromProjectionRow(
  row: Record<string, unknown>,
): ConversationSummary {
  return {
    conversation_id: String(row['conversation_id']),
    started_at: numberCol(row, 'started_at'),
    finished_at: nullableNumber(row['finished_at']),
    duration_ms: nullableNumber(row['duration_ms']),
    trace_count: numberCol(row, 'trace_count'),
    span_count: numberCol(row, 'span_count'),
    error_span_count: numberCol(row, 'error_span_count'),
    status: String(row['status'] ?? 'UNSET'),
    primary_user_id: nullableString(row['primary_user_id']),
    user_ids: stringArray(row['user_ids']),
    models: stringArray(row['models']),
    ...tokenTotalsFromProjectionRow(row),
    ...traceIoFromProjectionRow(row),
    first_ingested_at: numberCol(row, 'first_ingested_at'),
    last_ingested_at: numberCol(row, 'last_ingested_at'),
    updated_at: numberCol(row, 'updated_at'),
  };
}

export function observedUserSummaryFromProjectionRow(
  row: Record<string, unknown>,
): ObservedUserSummary {
  return {
    user_id: String(row['user_id']),
    user_hash: nullableString(row['user_hash']),
    first_seen_at: numberCol(row, 'first_seen_at'),
    last_seen_at: numberCol(row, 'last_seen_at'),
    trace_count: numberCol(row, 'trace_count'),
    conversation_count: numberCol(row, 'conversation_count'),
    span_count: numberCol(row, 'span_count'),
    error_span_count: numberCol(row, 'error_span_count'),
    status: String(row['status'] ?? 'UNSET'),
    environments: stringArray(row['environments']),
    models: stringArray(row['models']),
    ...tokenTotalsFromProjectionRow(row),
    first_ingested_at: numberCol(row, 'first_ingested_at'),
    last_ingested_at: numberCol(row, 'last_ingested_at'),
    updated_at: numberCol(row, 'updated_at'),
  };
}

function traceIoFromProjectionRow(row: Record<string, unknown>) {
  return {
    input_preview: nullableString(row['input_preview']),
    output_preview: nullableString(row['output_preview']),
  };
}

function tokenTotalsFromProjectionRow(row: Record<string, unknown>) {
  const input_tokens = numberCol(row, 'input_tokens');
  const output_tokens = numberCol(row, 'output_tokens');
  const reasoning_output_tokens = numberCol(row, 'reasoning_output_tokens');
  const cache_creation_input_tokens = numberCol(row, 'cache_creation_input_tokens');
  const cache_read_input_tokens = numberCol(row, 'cache_read_input_tokens');
  return {
    input_tokens,
    output_tokens,
    reasoning_output_tokens,
    cache_creation_input_tokens,
    cache_read_input_tokens,
    total_tokens: totalTokensFromOtelUsage({
      input_tokens,
      output_tokens,
    }),
    total_cost_usd: numberCol(row, 'total_cost_usd'),
  };
}

function normalizeStatsBucketMs(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function traceListCursorCondition(cursor: ListTraceOptions['cursor']): SQL | null {
  if (!cursor || !Number.isFinite(cursor.startedAt) || cursor.traceId.trim() === '') return null;
  const startedAt = Math.floor(cursor.startedAt);
  const traceId = cursor.traceId.trim();
  return sql`(started_at < ${startedAt} OR (started_at = ${startedAt} AND trace_id < ${traceId}))`;
}

export function conversationListCursorCondition(
  cursor: ListConversationOptions['cursor'],
): SQL | null {
  if (!cursor || !Number.isFinite(cursor.startedAt) || cursor.conversationId.trim() === '') {
    return null;
  }
  const startedAt = Math.floor(cursor.startedAt);
  const conversationId = cursor.conversationId.trim();
  return sql`(started_at < ${startedAt} OR (started_at = ${startedAt} AND conversation_id < ${conversationId}))`;
}

export function observedUserListCursorCondition(
  cursor: ListObservedUserOptions['cursor'],
): SQL | null {
  if (!cursor || !Number.isFinite(cursor.lastSeenAt) || cursor.userId.trim() === '') return null;
  const lastSeenAt = Math.floor(cursor.lastSeenAt);
  const userId = cursor.userId.trim();
  return sql`(last_seen_at < ${lastSeenAt} OR (last_seen_at = ${lastSeenAt} AND user_id < ${userId}))`;
}

export function conversationSummaryRangeCondition(
  range: ListConversationOptions['range'],
): SQL | null {
  if (!range) return null;
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  return sql`started_at >= ${range.startMs} AND started_at <= ${range.endMs} AND event_date >= ${eventDateRange.startDate} AND event_date <= ${eventDateRange.endDate}`;
}

export function observedUserSummaryRangeCondition(
  range: ListObservedUserOptions['range'],
): SQL | null {
  if (!range) return null;
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  return sql`last_seen_at >= ${range.startMs} AND last_seen_at <= ${range.endMs} AND event_date >= ${eventDateRange.startDate} AND event_date <= ${eventDateRange.endDate}`;
}

function conversationRollupRangeCondition(range: ListConversationOptions['range']): SQL | null {
  if (!range) return null;
  return sql`started_at >= ${range.startMs} AND started_at <= ${range.endMs}`;
}

function observedUserRollupRangeCondition(range: ListObservedUserOptions['range']): SQL | null {
  if (!range) return null;
  return sql`last_seen_at >= ${range.startMs} AND last_seen_at <= ${range.endMs}`;
}

function conversationUserIdsRollupExpression(dialect: TelemetrySqlDialect): SQL {
  if (dialect.name === 'basin-sql') {
    return sql`CASE
      WHEN min(user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '') IS NULL THEN NULL
      ELSE concat('["', min(user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != ''), '"]')
    END`;
  }
  return sql`list(DISTINCT user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '')`;
}

function traceSummaryArrayRollupExpression(dialect: TelemetrySqlDialect, column: SQL): SQL {
  if (dialect.name === 'basin-sql') {
    return sql`min(${column}) FILTER (WHERE ${column} IS NOT NULL AND ${column} != '' AND ${column} != '[]')`;
  }
  return sql`list_distinct(flatten(list(${column}) FILTER (WHERE ${column} IS NOT NULL)))`;
}

function summaryEventDateRange(range: ListTraceOptions['range']) {
  return range ? eventDateRangeFromMs(range.startMs, range.endMs) : undefined;
}

function traceSummarySourceRangeCondition(range: ListTraceOptions['range']): SQL {
  if (!range) return sql``;
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  return sql`
    AND started_at >= ${range.startMs}
    AND started_at <= ${range.endMs}
    AND event_date >= ${eventDateRange.startDate}
    AND event_date <= ${eventDateRange.endDate}
  `;
}

function aliasedSpanRangeConditions(range: ListTraceOptions['range']): SQL[] {
  if (!range) return [];
  const conditions: SQL[] = [
    sql`s.start_ms >= ${range.startMs}`,
    sql`s.start_ms <= ${range.endMs}`,
  ];
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  if (eventDateRange.startDate) conditions.push(sql`s.event_date >= ${eventDateRange.startDate}`);
  if (eventDateRange.endDate) conditions.push(sql`s.event_date <= ${eventDateRange.endDate}`);
  return conditions;
}

function aliasedSpanSearchSourceFilters(project: string, range: ListTraceOptions['range']): SQL[] {
  return [sql`s.project_id = ${project}`, ...aliasedSpanRangeConditions(range)];
}

function assertTraceSearchRange(hasSearch: boolean, range: ListTraceOptions['range']): void {
  if (!hasSearch || range) return;
  throw new Error('Trace search requires an explicit time range');
}
