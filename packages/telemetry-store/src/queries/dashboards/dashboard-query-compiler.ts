import {
  type FilterOperator,
  type MetricFilter,
  type DashboardWidgetQueryResult,
  type DashboardWidgetTrend,
  type TimeBucket,
  type WidgetQueryShape,
  type WidgetSortDefinition,
} from '@provon/observability/dashboards/definition';
import type { DashboardQueryWidgetDefinition } from '@provon/observability/dashboards/query-service';
import { DASHBOARD_BUCKET_MS } from '@provon/observability/dashboards/options';
import type {
  TelemetryQueryExecutionOptions,
  TelemetryQueryExecutor,
} from '../../sql/query-executor.js';
import { compileQuestionMarkSql } from '../../sql/query-executor.js';
import {
  SPANS_QUERY_VIEW,
  type MetricQueryDefinition,
  type SpansQueryViewDeclaration,
} from './spans-query-view.js';
import {
  GEN_AI_USAGE_TOKEN_SQL_COLUMNS,
  sumGenAIUsageTokenSql,
  sumOtelTotalTokensSql,
} from '../gen-ai-usage.js';
import {
  dedupedSpansTableExpression,
  dedupedTraceSummariesTableExpression,
  type TelemetryTableShape,
} from '../../schema/read-model.js';
import { DEFAULT_TRACE_SUMMARIES_TABLE } from '../../schema/table-names.js';
import { eventDateFromMs, eventDateRangeFromMs } from '../../duckdb/sql.js';
import { duckDbTelemetrySqlDialect, type TelemetrySqlDialect } from '../../sql/dialect.js';

const DEFAULT_SERIES_LIMIT = 8;
const MAX_WIDGET_LIMIT = 1000;
const MAX_FILLED_TIME_SERIES_POINTS = 10_000;
const MAX_UNFILLED_TIME_SERIES_ROWS = 5_000;
const VALID_QUERY_SHAPES = new Set<WidgetQueryShape>(['single', 'timeseries', 'breakdown']);
const VALID_TIME_BUCKETS = new Set<TimeBucket>(['hour', 'day', 'week', 'month']);
const TIME_BUCKET_GRAIN_ORDER: readonly TimeBucket[] = ['hour', 'day', 'week', 'month'];
const VALID_SORT_FIELDS = new Set<WidgetSortDefinition['field']>([
  'metric_value',
  'dimension',
  'time',
]);
const VALID_SORT_DIRECTIONS = new Set<WidgetSortDefinition['direction']>(['asc', 'desc']);
const VALID_FILTER_OPERATORS = new Set<FilterOperator>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
]);

const SPAN_LATENCY_MS = 'CASE WHEN end_ms >= start_ms THEN end_ms - start_ms ELSE NULL END';

function summaryMetricExpressions(dialect: TelemetrySqlDialect): Record<string, string> {
  return {
    total_traces: 'COUNT(*)',
    total_spans: 'COALESCE(SUM(span_count), 0)',
    error_count: 'COALESCE(SUM(error_span_count), 0)',
    error_rate:
      'CASE WHEN COALESCE(SUM(span_count), 0) = 0 THEN NULL ELSE COALESCE(SUM(error_span_count), 0) * 100.0 / SUM(span_count) END',
    avg_latency: 'AVG(duration_ms)',
    p50_latency: dialect.percentileCont('duration_ms', 0.5),
    p95_latency: dialect.percentileCont('duration_ms', 0.95),
    p99_latency: dialect.percentileCont('duration_ms', 0.99),
    unique_users: "COUNT(DISTINCT user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '')",
    total_conversations:
      "COUNT(DISTINCT conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '')",
    failed_conversations:
      "COUNT(DISTINCT conversation_id) FILTER (WHERE error_span_count > 0 AND conversation_id IS NOT NULL AND conversation_id != '')",
    tool_span_count: 'COALESCE(SUM(tool_span_count), 0)',
    total_tokens: sumOtelTotalTokensSql(),
    input_tokens: sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens),
    output_tokens: sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.outputTokens),
    total_cost: 'COALESCE(SUM(total_cost_usd), 0)',
  };
}

const SUMMARY_BREAKDOWN_HAVING: Record<string, string> = {
  failed_conversations: 'metric_value > 0',
};

function summaryDimensionExpressions(dialect: TelemetrySqlDialect): Record<string, string> {
  if (dialect.name === 'basin-sql') {
    return {
      model: "coalesce(json_get_str(models, 0), 'unknown')",
      environment: "coalesce(json_get_str(environments, 0), 'default')",
      user: "coalesce(user_id, 'anonymous')",
      agent: "coalesce(json_get_str(agents, 0), 'unknown')",
      status: "coalesce(status, 'UNSET')",
      trace_name: "coalesce(root_span_name, 'unnamed trace')",
      provider: "coalesce(json_get_str(providers, 0), 'unknown')",
      workflow: "coalesce(json_get_str(workflows, 0), 'unknown')",
      tool: "coalesce(json_get_str(tools, 0), 'unknown')",
      conversation: "coalesce(conversation_id, 'none')",
    };
  }
  return {
    model: "coalesce(models[1], 'unknown')",
    environment: "coalesce(environments[1], 'default')",
    user: "coalesce(user_id, 'anonymous')",
    agent: "coalesce(agents[1], 'unknown')",
    status: "coalesce(status, 'UNSET')",
    trace_name: "coalesce(root_span_name, 'unnamed trace')",
    provider: "coalesce(providers[1], 'unknown')",
    workflow: "coalesce(workflows[1], 'unknown')",
    tool: "coalesce(tools[1], 'unknown')",
    conversation: "coalesce(conversation_id, 'none')",
  };
}

/** Which read model serves a compiled widget: the summary table or the span fact table. */
export type DashboardWidgetSource = 'summaries' | 'spans';

type CompiledSql = { sql: string; params: unknown[]; source: DashboardWidgetSource };
export interface DashboardQueryTables {
  spansTable?: string;
  traceSummariesTable?: string;
  summaryTableShape?: TelemetryTableShape;
  readModel?: 'summaries' | 'append-only-spans';
  sqlDialect?: TelemetrySqlDialect;
}
type SummaryFilterBinding =
  | { kind: 'scalar'; expression: string }
  | { kind: 'array'; expression: string };

const SUMMARY_FILTER_BINDINGS: Record<string, SummaryFilterBinding> = {
  name: { kind: 'scalar', expression: 'root_span_name' },
  status: { kind: 'scalar', expression: 'status' },
  environment: { kind: 'array', expression: 'environments' },
  provider_name: { kind: 'array', expression: 'providers' },
  request_model: { kind: 'array', expression: 'models' },
  response_model: { kind: 'array', expression: 'models' },
  agent_id: { kind: 'array', expression: 'agents' },
  agent_name: { kind: 'array', expression: 'agents' },
  workflow_name: { kind: 'array', expression: 'workflows' },
  tool_name: { kind: 'array', expression: 'tools' },
  tool_type: { kind: 'array', expression: 'tools' },
  user_id: { kind: 'scalar', expression: 'user_id' },
  conversation_id: { kind: 'scalar', expression: 'conversation_id' },
  start_ms: { kind: 'scalar', expression: 'started_at' },
  end_ms: { kind: 'scalar', expression: 'finished_at' },
  total_cost_usd: { kind: 'scalar', expression: 'total_cost_usd' },
  input_tokens: { kind: 'scalar', expression: 'input_tokens' },
  output_tokens: { kind: 'scalar', expression: 'output_tokens' },
};

export function compileWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  tables: DashboardQueryTables = {},
): CompiledSql {
  const dialect = tables.sqlDialect ?? duckDbTelemetrySqlDialect;
  assertValidQueryShape(widget.query.shape);
  const declaration = spansQueryViewWithTables(tables, projectId, startMs, endMs, dialect);
  const metric = declaration.metrics[widget.query.metric];
  if (!metric) throw new Error(`Unknown metric: ${widget.query.metric}`);
  assertKnownDimensionIds(widget, declaration);
  assertKnownFilters(declaration, widget.query.filters);

  const isTimeSeries = widget.query.shape === 'timeseries';
  const compiled = isTimeSeries
    ? compileTimeSeriesWidgetSql(
        projectId,
        startMs,
        endMs,
        widget,
        declaration,
        metric,
        tables,
        dialect,
      )
    : compileAggregateWidgetSql(
        projectId,
        startMs,
        endMs,
        widget,
        declaration,
        metric,
        tables,
        dialect,
      );
  const query = compileQuestionMarkSql(compiled.sql, compiled.params);
  return { sql: query.sql, params: [...query.params], source: compiled.source };
}

export async function executeWidgetQuery(
  executor: TelemetryQueryExecutor,
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  options: TelemetryQueryExecutionOptions = {},
  tables: DashboardQueryTables = {},
): Promise<Record<string, unknown>[]> {
  throwIfAborted(options.signal);
  const compiled = compileWidgetSql(projectId, startMs, endMs, widget, tables);
  const { rows } = await executor.execute(compiled, options);
  throwIfAborted(options.signal);
  return finalizeWidgetRows(rows, widget, startMs, endMs, tables);
}

/**
 * Applies the widget's read-model shaping (time-bucket filling and group keys)
 * to rows produced by either a single-widget query or a batched one. Kept
 * separate from execution so a batch can reuse the exact same shaping rules.
 */
export function finalizeWidgetRows(
  rows: Record<string, unknown>[],
  widget: DashboardQueryWidgetDefinition,
  startMs: number,
  endMs: number,
  tables: DashboardQueryTables = {},
): Record<string, unknown>[] {
  const dialect = tables.sqlDialect ?? duckDbTelemetrySqlDialect;
  return deriveGroupKeys(fillTimeSeriesRowsIfNeeded(rows, widget, startMs, endMs, dialect), widget);
}

export async function executeWidgetQueryWithPriorRange(
  executor: TelemetryQueryExecutor,
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  options: TelemetryQueryExecutionOptions = {},
  tables: DashboardQueryTables = {},
): Promise<DashboardWidgetQueryResult> {
  throwIfAborted(options.signal);
  if (!shouldCalculatePriorRangeTrend(widget) || startMs <= 0 || endMs <= startMs) {
    const rows = await executeWidgetQuery(
      executor,
      projectId,
      startMs,
      endMs,
      widget,
      options,
      tables,
    );
    return { rows, trend: null };
  }

  const durationMs = endMs - startMs;
  const priorStartMs = Math.max(0, startMs - durationMs);
  const priorEndMs = startMs;
  const [rows, priorRows] = await Promise.all([
    executeWidgetQuery(executor, projectId, startMs, endMs, widget, options, tables),
    executeWidgetQuery(executor, projectId, priorStartMs, priorEndMs, widget, options, tables),
  ]);
  throwIfAborted(options.signal);
  return {
    rows,
    trend: calculateWidgetTrend(widget, rows, priorRows),
  };
}

export function shouldCalculatePriorRangeTrend(widget: DashboardQueryWidgetDefinition): boolean {
  return widget.query.shape === 'single';
}

function spansQueryViewWithTables(
  tables: DashboardQueryTables,
  projectId: string,
  startMs: number,
  endMs: number,
  dialect: TelemetrySqlDialect,
): SpansQueryViewDeclaration {
  const declaration = SPANS_QUERY_VIEW;
  if (!tables.spansTable) {
    return { ...declaration, metrics: dashboardMetricsForDialect(declaration, dialect) };
  }
  const table =
    tables.readModel === 'append-only-spans'
      ? dedupedSpansTableExpression(tables.spansTable, {
          projectId,
          startMs,
          endMs,
          eventDateRange: eventDateRangeFromMs(startMs, endMs),
        })
      : safeConfiguredTableName(tables.spansTable, declaration.table, dialect);
  return { ...declaration, table, metrics: dashboardMetricsForDialect(declaration, dialect) };
}

function dashboardMetricsForDialect(
  declaration: SpansQueryViewDeclaration,
  dialect: TelemetrySqlDialect,
): SpansQueryViewDeclaration['metrics'] {
  const p50 = requiredMetric(declaration, 'p50_latency');
  const p95 = requiredMetric(declaration, 'p95_latency');
  const p99 = requiredMetric(declaration, 'p99_latency');
  return {
    ...declaration.metrics,
    p50_latency: {
      ...p50,
      expression: dialect.percentileCont(SPAN_LATENCY_MS, 0.5),
    },
    p95_latency: {
      ...p95,
      expression: dialect.percentileCont(SPAN_LATENCY_MS, 0.95),
    },
    p99_latency: {
      ...p99,
      expression: dialect.percentileCont(SPAN_LATENCY_MS, 0.99),
    },
  };
}

function requiredMetric(
  declaration: SpansQueryViewDeclaration,
  metricId: string,
): MetricQueryDefinition {
  const metric = declaration.metrics[metricId];
  if (!metric) throw new Error(`Dashboard view ${declaration.id} is missing metric: ${metricId}`);
  return metric;
}

function traceSummariesTable(
  tables: DashboardQueryTables,
  projectId: string,
  startMs: number,
  endMs: number,
  dialect: TelemetrySqlDialect,
): string {
  if (tables.summaryTableShape === 'append-only') {
    return dedupedTraceSummariesTableExpression(
      tables.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE,
      {
        projectId,
        startMs,
        endMs,
        eventDateRange: eventDateRangeFromMs(startMs, endMs),
      },
    );
  }
  return safeConfiguredTableName(
    tables.traceSummariesTable,
    DEFAULT_TRACE_SUMMARIES_TABLE,
    dialect,
  );
}

function safeConfiguredTableName(
  value: string | undefined,
  fallback: string,
  dialect: TelemetrySqlDialect,
): string {
  return value ? dialect.identifierName(value) : fallback;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('Dashboard query aborted');
  error.name = 'AbortError';
  throw error;
}

function compileAggregateWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  declaration: SpansQueryViewDeclaration,
  metric: MetricQueryDefinition,
  tables: DashboardQueryTables,
  dialect: TelemetrySqlDialect,
): CompiledSql {
  const summaryQuery = compileSummaryAggregateWidgetSql(
    projectId,
    startMs,
    endMs,
    widget,
    tables,
    dialect,
  );
  if (summaryQuery) return summaryQuery;

  const params: unknown[] = [projectId, startMs, endMs];
  const { whereClause, params: filterParams } = compileWhereClause(
    declaration,
    widget.query.filters,
  );
  params.push(...filterParams);

  const dimensions = compileDimensionSelections(widget, declaration);
  const selectExpressions = [
    ...dimensions.selectExpressions,
    `${metric.expression} AS metric_value`,
  ];
  const groupClause =
    dimensions.groupColumns.length > 0 ? `GROUP BY ${dimensions.groupColumns.join(', ')}` : '';
  const havingClause =
    dimensions.groupColumns.length > 0 && metric.breakdownHaving
      ? `HAVING ${metric.breakdownHaving}`
      : '';
  const orderClause = compileOrderClause(widget, dimensions.dimensionAliases);
  const limitClause = compileLimitClause(widget, dimensions.groupColumns.length > 0);

  return {
    sql: `
      SELECT ${selectExpressions.join(', ')}
      FROM ${declaration.table}
      WHERE ${whereClause}
      ${groupClause}
      ${havingClause}
      ${orderClause}
      ${limitClause}
    `.trim(),
    params,
    source: 'spans',
  };
}

/**
 * Floor a millisecond column to a bucket boundary. SQL `/` is floating point
 * on DuckDB, so `(value / bucket) * bucket` does not produce bucket keys there.
 * Modulo is integer-stable across the supported dialects.
 */
function compileTimeBucketExpression(column: string, bucketMs: number): string {
  const value = `CAST(${column} AS BIGINT)`;
  return `(${value} - (${value} % ${bucketMs}))`;
}

function compileTimeSeriesWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  declaration: SpansQueryViewDeclaration,
  metric: MetricQueryDefinition,
  tables: DashboardQueryTables,
  dialect: TelemetrySqlDialect,
): CompiledSql {
  const timeBucket = resolveWidgetTimeBucket(widget.query.timeBucket);
  const bucketMs = DASHBOARD_BUCKET_MS[timeBucket];
  assertBoundedTimeSeriesRange(startMs, endMs, bucketMs);
  const summaryQuery = compileSummaryTimeSeriesWidgetSql(
    projectId,
    startMs,
    endMs,
    widget,
    bucketMs,
    tables,
    dialect,
  );
  if (summaryQuery) return summaryQuery;

  if (startMs <= 0 || !dialect.supportsSyntheticSeriesTable) {
    return compileUnfilledTimeSeriesWidgetSql(
      projectId,
      startMs,
      endMs,
      widget,
      declaration,
      metric,
      bucketMs,
    );
  }
  const bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  const bucketEndExclusiveMs = Math.floor(endMs / bucketMs) * bucketMs + bucketMs;
  const bucketCount = Math.max(1, Math.ceil((bucketEndExclusiveMs - bucketStartMs) / bucketMs));
  const bucketRangeSql = compileBucketRangeTableFunction(
    bucketStartMs,
    bucketEndExclusiveMs,
    bucketMs,
    dialect,
  );
  const params: unknown[] = [projectId, startMs, endMs];
  const { whereClause, params: filterParams } = compileWhereClause(
    declaration,
    widget.query.filters,
  );
  params.push(...filterParams);

  const dimensions = compileDimensionSelections(widget, declaration);
  const aggregateSelect = [
    `${compileTimeBucketExpression(declaration.timeColumn, bucketMs)} AS time_key`,
    ...dimensions.selectExpressions,
    `${metric.expression} AS metric_value`,
  ];
  const aggregateGroups = ['time_key', ...dimensions.groupColumns];

  if (dimensions.groupColumns.length === 0) {
    return {
      sql: `
        WITH
          buckets AS (
            SELECT range AS time_key
            FROM ${bucketRangeSql}
          ),
          aggregated AS (
            SELECT ${aggregateSelect.join(', ')}
            FROM ${declaration.table}
            WHERE ${whereClause}
            GROUP BY ${aggregateGroups.join(', ')}
          ),
          has_data AS (
            SELECT 1
            FROM aggregated
            LIMIT 1
          )
        SELECT b.time_key, coalesce(a.metric_value, 0) AS metric_value
        FROM buckets b
        CROSS JOIN has_data
        LEFT JOIN aggregated a ON a.time_key = b.time_key
        ORDER BY b.time_key ASC
      `.trim(),
      params,
      source: 'spans',
    };
  }

  const limit = clampFilledSeriesLimit(widget.query.limit, bucketCount);
  const dimensionColumns = dimensions.dimensionAliases;
  const dimensionColumnList = dimensionColumns.join(', ');
  const equality = dimensionColumns
    .map((column) => `a.${column} IS NOT DISTINCT FROM s.${column}`)
    .join(' AND ');

  return {
    sql: `
      WITH
        buckets AS (
          SELECT range AS time_key
          FROM ${bucketRangeSql}
        ),
        aggregated AS (
          SELECT ${aggregateSelect.join(', ')}
          FROM ${declaration.table}
          WHERE ${whereClause}
          GROUP BY ${aggregateGroups.join(', ')}
        ),
        series_keys AS (
          SELECT ${dimensionColumnList}, SUM(metric_value) AS sort_metric
          FROM aggregated
          GROUP BY ${dimensionColumnList}
          ORDER BY sort_metric DESC
          LIMIT ${limit}
        )
      SELECT b.time_key, ${dimensionColumns.map((column) => `s.${column}`).join(', ')}, coalesce(a.metric_value, 0) AS metric_value
      FROM buckets b
      CROSS JOIN series_keys s
      LEFT JOIN aggregated a ON a.time_key = b.time_key AND ${equality}
      ORDER BY b.time_key ASC, ${dimensionColumns.map((column) => `s.${column} ASC`).join(', ')}
    `.trim(),
    params,
    source: 'spans',
  };
}

function compileUnfilledTimeSeriesWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  declaration: SpansQueryViewDeclaration,
  metric: MetricQueryDefinition,
  bucketMs: number,
): CompiledSql {
  const params: unknown[] = [projectId, startMs, endMs];
  const { whereClause, params: filterParams } = compileWhereClause(
    declaration,
    widget.query.filters,
  );
  params.push(...filterParams);

  const dimensions = compileDimensionSelections(widget, declaration);
  const selectExpressions = [
    `${compileTimeBucketExpression(declaration.timeColumn, bucketMs)} AS time_key`,
    ...dimensions.selectExpressions,
    `${metric.expression} AS metric_value`,
  ];
  const groupColumns = ['time_key', ...dimensions.groupColumns];

  return {
    sql: `
      SELECT ${selectExpressions.join(', ')}
      FROM ${declaration.table}
      WHERE ${whereClause}
      GROUP BY ${groupColumns.join(', ')}
      ORDER BY time_key ASC${dimensions.groupColumns.length > 0 ? ', metric_value DESC' : ''}
      LIMIT ${MAX_UNFILLED_TIME_SERIES_ROWS}
    `.trim(),
    params,
    source: 'spans',
  };
}

function compileSummaryTimeSeriesWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  bucketMs: number,
  tables: DashboardQueryTables,
  dialect: TelemetrySqlDialect,
): CompiledSql | null {
  if (tables.readModel === 'append-only-spans' || widget.query.timeBasis === 'span_start')
    return null;
  const metricExpression = summaryMetricExpressions(dialect)[widget.query.metric];
  if (!metricExpression) return null;

  const where = compileSummaryWhereClause(projectId, startMs, endMs, widget.query.filters, dialect);
  if (!where) return null;
  const dimensions = compileSummaryDimensionSelections(widget, dialect);
  if (!dimensions) return null;

  const bucketExpression = compileTimeBucketExpression('started_at', bucketMs);
  const selectExpressions = [
    `${bucketExpression} AS time_key`,
    ...dimensions.selectExpressions,
    `${metricExpression} AS metric_value`,
  ];
  const groupColumns = ['time_key', ...dimensions.groupColumns];

  if (startMs <= 0 || !dialect.supportsSyntheticSeriesTable) {
    return {
      sql: `
        SELECT ${selectExpressions.join(', ')}
        FROM ${traceSummariesTable(tables, projectId, startMs, endMs, dialect)}
        WHERE ${where.whereClause}
        GROUP BY ${groupColumns.join(', ')}
        ORDER BY time_key ASC${dimensions.groupColumns.length > 0 ? ', metric_value DESC' : ''}
        LIMIT ${MAX_UNFILLED_TIME_SERIES_ROWS}
      `.trim(),
      params: where.params,
      source: 'summaries',
    };
  }

  const bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  const bucketEndExclusiveMs = Math.floor(endMs / bucketMs) * bucketMs + bucketMs;
  const bucketCount = Math.max(1, Math.ceil((bucketEndExclusiveMs - bucketStartMs) / bucketMs));
  const bucketRangeSql = compileBucketRangeTableFunction(
    bucketStartMs,
    bucketEndExclusiveMs,
    bucketMs,
    dialect,
  );

  if (dimensions.groupColumns.length === 0) {
    return {
      sql: `
        WITH
          buckets AS (
            SELECT range AS time_key
            FROM ${bucketRangeSql}
          ),
          aggregated AS (
            SELECT ${selectExpressions.join(', ')}
            FROM ${traceSummariesTable(tables, projectId, startMs, endMs, dialect)}
            WHERE ${where.whereClause}
            GROUP BY ${groupColumns.join(', ')}
          ),
          has_data AS (
            SELECT 1
            FROM aggregated
            LIMIT 1
          )
        SELECT b.time_key, coalesce(a.metric_value, 0) AS metric_value
        FROM buckets b
        CROSS JOIN has_data
        LEFT JOIN aggregated a ON a.time_key = b.time_key
        ORDER BY b.time_key ASC
      `.trim(),
      params: where.params,
      source: 'summaries',
    };
  }

  const limit = clampFilledSeriesLimit(widget.query.limit, bucketCount);
  const dimensionColumns = dimensions.dimensionAliases;
  const dimensionColumnList = dimensionColumns.join(', ');
  const equality = dimensionColumns
    .map((column) => `a.${column} IS NOT DISTINCT FROM s.${column}`)
    .join(' AND ');

  return {
    sql: `
      WITH
        buckets AS (
          SELECT range AS time_key
          FROM ${bucketRangeSql}
        ),
        aggregated AS (
          SELECT ${selectExpressions.join(', ')}
          FROM ${traceSummariesTable(tables, projectId, startMs, endMs, dialect)}
          WHERE ${where.whereClause}
          GROUP BY ${groupColumns.join(', ')}
        ),
        series_keys AS (
          SELECT ${dimensionColumnList}, SUM(metric_value) AS sort_metric
          FROM aggregated
          GROUP BY ${dimensionColumnList}
          ORDER BY sort_metric DESC
          LIMIT ${limit}
        )
      SELECT b.time_key, ${dimensionColumns.map((column) => `s.${column}`).join(', ')}, coalesce(a.metric_value, 0) AS metric_value
      FROM buckets b
      CROSS JOIN series_keys s
      LEFT JOIN aggregated a ON a.time_key = b.time_key AND ${equality}
      ORDER BY b.time_key ASC, ${dimensionColumns.map((column) => `s.${column} ASC`).join(', ')}
    `.trim(),
    params: where.params,
    source: 'summaries',
  };
}

function compileSummaryAggregateWidgetSql(
  projectId: string,
  startMs: number,
  endMs: number,
  widget: DashboardQueryWidgetDefinition,
  tables: DashboardQueryTables,
  dialect: TelemetrySqlDialect,
): CompiledSql | null {
  if (tables.readModel === 'append-only-spans') return null;
  const metricExpression = summaryMetricExpressions(dialect)[widget.query.metric];
  if (!metricExpression) return null;

  const where = compileSummaryWhereClause(projectId, startMs, endMs, widget.query.filters, dialect);
  if (!where) return null;

  const dimensions = compileSummaryDimensionSelections(widget, dialect);
  if (!dimensions) return null;

  const selectExpressions = [
    ...dimensions.selectExpressions,
    `${metricExpression} AS metric_value`,
  ];
  const groupClause =
    dimensions.groupColumns.length > 0 ? `GROUP BY ${dimensions.groupColumns.join(', ')}` : '';
  const havingClause =
    dimensions.groupColumns.length > 0 && SUMMARY_BREAKDOWN_HAVING[widget.query.metric]
      ? `HAVING ${SUMMARY_BREAKDOWN_HAVING[widget.query.metric]}`
      : '';
  const orderClause = compileOrderClause(widget, dimensions.dimensionAliases);
  const limitClause = compileLimitClause(widget, dimensions.groupColumns.length > 0);

  return {
    sql: `
      SELECT ${selectExpressions.join(', ')}
      FROM ${traceSummariesTable(tables, projectId, startMs, endMs, dialect)}
      WHERE ${where.whereClause}
      ${groupClause}
      ${havingClause}
      ${orderClause}
      ${limitClause}
    `.trim(),
    params: where.params,
    source: 'summaries',
  };
}

function compileSummaryDimensionSelections(
  widget: DashboardQueryWidgetDefinition,
  dialect: TelemetrySqlDialect,
): {
  selectExpressions: string[];
  groupColumns: string[];
  dimensionAliases: string[];
} | null {
  const expressions = summaryDimensionExpressions(dialect);
  const dimensionIds = widget.query.dimensions ?? [];
  const selectExpressions: string[] = [];
  const groupColumns: string[] = [];
  const dimensionAliases: string[] = [];

  for (const [index, dimensionId] of dimensionIds.entries()) {
    const expression = expressions[dimensionId];
    if (!expression) return null;
    const alias = `dimension_${index}_key`;
    selectExpressions.push(`${expression} AS ${alias}`);
    groupColumns.push(alias);
    dimensionAliases.push(alias);
  }

  return { selectExpressions, groupColumns, dimensionAliases };
}

function compileSummaryWhereClause(
  projectId: string,
  startMs: number,
  endMs: number,
  filters: MetricFilter[] | undefined,
  dialect: TelemetrySqlDialect,
): { whereClause: string; params: unknown[] } | null {
  const params: unknown[] = [
    projectId,
    startMs,
    endMs,
    eventDateFromMs(startMs),
    eventDateFromMs(endMs),
  ];
  const conditions = [
    'project_id = ?',
    'started_at >= ?',
    'started_at <= ?',
    'event_date >= ?',
    'event_date <= ?',
  ];

  for (const filter of filters ?? []) {
    const binding = SUMMARY_FILTER_BINDINGS[filter.column];
    if (!binding) return null;
    const compiled = compileSummaryFilterCondition(binding, filter, dialect);
    if (!compiled) return null;
    conditions.push(compiled.sql);
    params.push(...compiled.params);
  }

  return { whereClause: conditions.join(' AND '), params };
}

function compileSummaryFilterCondition(
  binding: SummaryFilterBinding,
  filter: MetricFilter,
  dialect: TelemetrySqlDialect,
): { sql: string; params: unknown[] } | null {
  if (binding.kind === 'array') {
    if (filter.value === null) {
      if (filter.operator === 'eq') {
        return { sql: `NOT ${dialect.arrayIsNotEmptyExpression(binding.expression)}`, params: [] };
      }
      if (filter.operator === 'neq') {
        return { sql: dialect.arrayIsNotEmptyExpression(binding.expression), params: [] };
      }
      return null;
    }
    if (filter.operator !== 'eq' && filter.operator !== 'neq') return null;
    const predicate = dialect.arrayContainsExpression(binding.expression, 'CAST(? AS VARCHAR)');
    return {
      sql: filter.operator === 'neq' ? `NOT ${predicate}` : predicate,
      params: [filter.value],
    };
  }

  if (filter.value === null) {
    if (filter.operator === 'eq') return { sql: `${binding.expression} IS NULL`, params: [] };
    if (filter.operator === 'neq') return { sql: `${binding.expression} IS NOT NULL`, params: [] };
    return null;
  }

  const { operatorSql, value } = compileFilterComparison(filter);
  return { sql: `${binding.expression} ${operatorSql} ?`, params: [value] };
}

function compileDimensionSelections(
  widget: DashboardQueryWidgetDefinition,
  declaration: SpansQueryViewDeclaration,
): {
  selectExpressions: string[];
  groupColumns: string[];
  dimensionAliases: string[];
} {
  const dimensionIds = widget.query.dimensions ?? [];
  const selectExpressions: string[] = [];
  const groupColumns: string[] = [];
  const dimensionAliases: string[] = [];

  for (const [index, dimensionId] of dimensionIds.entries()) {
    const dimension = declaration.dimensions[dimensionId];
    if (!dimension) throw new Error(`Unknown dimension: ${dimensionId}`);
    const alias = `dimension_${index}_key`;
    selectExpressions.push(`${dimension.expression} AS ${alias}`);
    groupColumns.push(alias);
    dimensionAliases.push(alias);
  }

  return { selectExpressions, groupColumns, dimensionAliases };
}

function assertKnownDimensionIds(
  widget: DashboardQueryWidgetDefinition,
  declaration: SpansQueryViewDeclaration,
): void {
  for (const dimensionId of widget.query.dimensions ?? []) {
    if (!declaration.dimensions[dimensionId]) throw new Error(`Unknown dimension: ${dimensionId}`);
  }
}

function assertKnownFilters(
  declaration: SpansQueryViewDeclaration,
  filters: MetricFilter[] | undefined,
): void {
  for (const filter of filters ?? []) {
    if (!declaration.filterColumns[filter.column]) {
      throw new Error(`Unknown filter column: ${filter.column}`);
    }
    assertValidFilterOperator(filter.operator, filter.column);
  }
}

function compileWhereClause(
  declaration: SpansQueryViewDeclaration,
  filters: MetricFilter[] | undefined,
): { whereClause: string; params: unknown[] } {
  const params: unknown[] = [];
  let whereClause = `project_id = ? AND ${declaration.timeColumn} >= ? AND ${declaration.timeColumn} <= ?`;

  for (const filter of filters ?? []) {
    const column = declaration.filterColumns[filter.column];
    if (!column) throw new Error(`Unknown filter column: ${filter.column}`);
    assertValidFilterOperator(filter.operator, filter.column);

    if (filter.value === null) {
      if (filter.operator === 'eq') {
        whereClause += ` AND ${column.column} IS NULL`;
        continue;
      }
      if (filter.operator === 'neq') {
        whereClause += ` AND ${column.column} IS NOT NULL`;
        continue;
      }
      throw new Error(`Filter ${filter.column} cannot compare null with ${filter.operator}`);
    }

    const { operatorSql, value } = compileFilterComparison(filter);
    whereClause += ` AND ${column.column} ${operatorSql} ?`;
    params.push(value);
  }

  return { whereClause, params };
}

function compileFilterComparison(filter: MetricFilter): { operatorSql: string; value: unknown } {
  switch (filter.operator) {
    case 'neq':
      return { operatorSql: '!=', value: filter.value };
    case 'gt':
      return { operatorSql: '>', value: filter.value };
    case 'gte':
      return { operatorSql: '>=', value: filter.value };
    case 'lt':
      return { operatorSql: '<', value: filter.value };
    case 'lte':
      return { operatorSql: '<=', value: filter.value };
    case 'contains':
      return { operatorSql: 'LIKE', value: `%${filter.value}%` };
    default:
      return { operatorSql: '=', value: filter.value };
  }
}

function compileOrderClause(
  widget: DashboardQueryWidgetDefinition,
  dimensionAliases: readonly string[],
): string {
  if (dimensionAliases.length === 0) return '';
  const sort = widget.query.sort ?? { field: 'metric_value', direction: 'desc' as const };
  assertValidSort(sort);
  const direction = sort.direction.toUpperCase();
  if (sort.field === 'dimension') {
    return `ORDER BY ${dimensionAliases.map((alias) => `${alias} ${direction}`).join(', ')}`;
  }
  return `ORDER BY metric_value ${direction}`;
}

function compileLimitClause(
  widget: DashboardQueryWidgetDefinition,
  hasDimensions: boolean,
): string {
  if (!hasDimensions) return '';
  return `LIMIT ${clampWidgetLimit(widget.query.limit, DEFAULT_SERIES_LIMIT)}`;
}

function clampWidgetLimit(value: number | undefined, fallback: number): number {
  if (!value || !Number.isInteger(value)) return fallback;
  return Math.max(1, Math.min(value, MAX_WIDGET_LIMIT));
}

function clampFilledSeriesLimit(value: number | undefined, bucketCount: number): number {
  const requested = clampWidgetLimit(value, DEFAULT_SERIES_LIMIT);
  const cappedByBucketCount = Math.floor(MAX_FILLED_TIME_SERIES_POINTS / Math.max(1, bucketCount));
  return Math.max(1, Math.min(requested, cappedByBucketCount));
}

function assertBoundedTimeSeriesRange(startMs: number, endMs: number, bucketMs: number): void {
  if (
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs < startMs
  ) {
    throw new Error('Dashboard time series range must use ordered, non-negative safe integers');
  }
  const bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  const bucketEndExclusiveMs = Math.floor(endMs / bucketMs) * bucketMs + bucketMs;
  const bucketCount = Math.max(1, Math.ceil((bucketEndExclusiveMs - bucketStartMs) / bucketMs));
  if (bucketCount > MAX_FILLED_TIME_SERIES_POINTS) {
    throw new Error(
      `Dashboard time series range exceeds the ${MAX_FILLED_TIME_SERIES_POINTS.toLocaleString('en-US')}-bucket limit`,
    );
  }
}

function compileBucketRangeTableFunction(
  startMs: number,
  endExclusiveMs: number,
  bucketMs: number,
  dialect: TelemetrySqlDialect,
): string {
  return dialect.syntheticSeriesTableExpression(startMs, endExclusiveMs, bucketMs);
}

function assertValidQueryShape(shape: DashboardQueryWidgetDefinition['query']['shape']): void {
  if (!VALID_QUERY_SHAPES.has(shape)) throw new Error(`Unknown widget query shape: ${shape}`);
}

/**
 * Selects the finest configured grain that still fits the filled-series bucket
 * limit. Unbounded "all time" callers first replace epoch bounds with the actual
 * data extent; this planner then keeps the requested grain whenever it fits and
 * only moves to a coarser grain when necessary. It never samples rows away.
 */
export function chooseDashboardTimeBucket(
  requested: DashboardQueryWidgetDefinition['query']['timeBucket'],
  startMs: number,
  endMs: number,
): TimeBucket {
  const requestedBucket = resolveWidgetTimeBucket(requested);
  const requestedIndex = TIME_BUCKET_GRAIN_ORDER.indexOf(requestedBucket);
  for (
    let index = Math.max(0, requestedIndex);
    index < TIME_BUCKET_GRAIN_ORDER.length;
    index += 1
  ) {
    const candidate = TIME_BUCKET_GRAIN_ORDER[index]!;
    if (
      boundedBucketCount(startMs, endMs, DASHBOARD_BUCKET_MS[candidate]) <=
      MAX_FILLED_TIME_SERIES_POINTS
    ) {
      return candidate;
    }
  }
  return 'month';
}

function boundedBucketCount(startMs: number, endMs: number, bucketMs: number): number {
  const bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  const bucketEndExclusiveMs = Math.floor(endMs / bucketMs) * bucketMs + bucketMs;
  return Math.max(1, Math.ceil((bucketEndExclusiveMs - bucketStartMs) / bucketMs));
}

function resolveWidgetTimeBucket(
  timeBucket: DashboardQueryWidgetDefinition['query']['timeBucket'],
): TimeBucket {
  if (timeBucket === undefined) return 'day';
  if (!VALID_TIME_BUCKETS.has(timeBucket)) throw new Error(`Unknown time bucket: ${timeBucket}`);
  return timeBucket;
}

function assertValidSort(sort: WidgetSortDefinition): void {
  if (!VALID_SORT_FIELDS.has(sort.field)) throw new Error(`Unknown sort field: ${sort.field}`);
  if (!VALID_SORT_DIRECTIONS.has(sort.direction)) {
    throw new Error(`Unknown sort direction: ${sort.direction}`);
  }
}

function assertValidFilterOperator(
  operator: MetricFilter['operator'],
  column: MetricFilter['column'],
): void {
  if (!VALID_FILTER_OPERATORS.has(operator)) {
    throw new Error(`Unknown filter operator for ${column}: ${operator}`);
  }
}

function fillTimeSeriesRowsIfNeeded(
  rows: Record<string, unknown>[],
  widget: DashboardQueryWidgetDefinition,
  startMs: number,
  endMs: number,
  dialect: TelemetrySqlDialect,
): Record<string, unknown>[] {
  if (dialect.supportsSyntheticSeriesTable || rows.length === 0 || startMs <= 0) return rows;
  if (widget.query.shape !== 'timeseries') return rows;

  const bucketMs = DASHBOARD_BUCKET_MS[resolveWidgetTimeBucket(widget.query.timeBucket)];
  const bucketStartMs = Math.floor(startMs / bucketMs) * bucketMs;
  const bucketEndExclusiveMs = Math.floor(endMs / bucketMs) * bucketMs + bucketMs;
  const buckets = bucketKeys(bucketStartMs, bucketEndExclusiveMs, bucketMs);
  const dimensionAliases = widgetDimensionAliases(widget);
  if (dimensionAliases.length === 0) {
    const values = new Map(rows.map((row) => [numberValue(row.time_key), row]));
    return buckets.map((timeKey) => ({
      time_key: timeKey,
      metric_value: numberValue(values.get(timeKey)?.metric_value),
    }));
  }

  const selectedSeries = selectTopTimeSeries(
    rows,
    dimensionAliases,
    widget.query.limit,
    buckets.length,
  );
  const rowByKey = new Map(rows.map((row) => [timeSeriesRowKey(row, dimensionAliases), row]));
  return buckets.flatMap((timeKey) =>
    selectedSeries.map((series) => {
      const row = rowByKey.get(`${timeKey}|${series.key}`);
      return {
        time_key: timeKey,
        ...series.values,
        metric_value: numberValue(row?.metric_value),
      };
    }),
  );
}

function deriveGroupKeys(
  rows: Record<string, unknown>[],
  widget: DashboardQueryWidgetDefinition,
): Record<string, unknown>[] {
  const dimensionAliases = widgetDimensionAliases(widget);
  if (dimensionAliases.length === 0) return rows;
  return rows.map((row) => ({
    ...row,
    group_key: dimensionAliases.map((alias) => stringValue(row[alias])).join(' / '),
  }));
}

function widgetDimensionAliases(widget: DashboardQueryWidgetDefinition): string[] {
  return (widget.query.dimensions ?? []).map((_dimension, index) => `dimension_${index}_key`);
}

function bucketKeys(startMs: number, endExclusiveMs: number, bucketMs: number): number[] {
  const keys: number[] = [];
  for (let timeKey = startMs; timeKey < endExclusiveMs; timeKey += bucketMs) {
    keys.push(timeKey);
  }
  return keys;
}

function selectTopTimeSeries(
  rows: Record<string, unknown>[],
  dimensionAliases: readonly string[],
  requestedLimit: number | undefined,
  bucketCount: number,
): Array<{ key: string; values: Record<string, unknown> }> {
  const series = new Map<string, { sortMetric: number; values: Record<string, unknown> }>();
  for (const row of rows) {
    const key = dimensionSeriesKey(row, dimensionAliases);
    const existing = series.get(key);
    const values = existing?.values ?? dimensionSeriesValues(row, dimensionAliases);
    series.set(key, {
      values,
      sortMetric: (existing?.sortMetric ?? 0) + numberValue(row.metric_value),
    });
  }
  const limit = clampFilledSeriesLimit(requestedLimit, bucketCount);
  return [...series.entries()]
    .sort((left, right) => {
      const delta = right[1].sortMetric - left[1].sortMetric;
      return delta !== 0
        ? delta
        : stringValue(left[1].values.group_key).localeCompare(
            stringValue(right[1].values.group_key),
          );
    })
    .slice(0, limit)
    .map(([key, value]) => ({ key, values: value.values }))
    .sort((left, right) =>
      stringValue(left.values.group_key).localeCompare(stringValue(right.values.group_key)),
    );
}

function timeSeriesRowKey(
  row: Record<string, unknown>,
  dimensionAliases: readonly string[],
): string {
  return `${numberValue(row.time_key)}|${dimensionSeriesKey(row, dimensionAliases)}`;
}

function dimensionSeriesKey(
  row: Record<string, unknown>,
  dimensionAliases: readonly string[],
): string {
  return JSON.stringify(dimensionAliases.map((alias) => row[alias] ?? null));
}

function dimensionSeriesValues(
  row: Record<string, unknown>,
  dimensionAliases: readonly string[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const alias of dimensionAliases) values[alias] = row[alias] ?? null;
  values.group_key = row.group_key ?? dimensionAliases.map((alias) => row[alias] ?? '').join(' / ');
  return values;
}

function numberValue(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function stringValue(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export function calculateWidgetTrend(
  widget: DashboardQueryWidgetDefinition,
  rows: Record<string, unknown>[],
  priorRows: Record<string, unknown>[],
): DashboardWidgetTrend {
  const currentValue = summarizeRowsForTrend(rows);
  const priorValue = summarizeRowsForTrend(priorRows);
  const absoluteDelta = currentValue - priorValue;
  const percentDelta = priorValue === 0 ? null : (absoluteDelta / Math.abs(priorValue)) * 100;
  const direction = absoluteDelta > 0 ? 'up' : absoluteDelta < 0 ? 'down' : 'flat';
  const metric = SPANS_QUERY_VIEW.metrics[widget.query.metric];
  if (!metric) throw new Error(`Unknown metric: ${widget.query.metric}`);
  const isGood =
    direction === 'flat' || metric.improvementDirection === 'neutral'
      ? null
      : (direction === 'up' && metric.improvementDirection === 'increase') ||
        (direction === 'down' && metric.improvementDirection === 'decrease');

  return { currentValue, priorValue, absoluteDelta, percentDelta, direction, isGood };
}

function summarizeRowsForTrend(rows: Record<string, unknown>[]): number {
  if (rows.length === 0) return 0;
  if (rows.length === 1) return Number(rows[0]?.metric_value ?? 0) || 0;
  return rows.reduce((sum, row) => sum + (Number(row.metric_value ?? 0) || 0), 0);
}
