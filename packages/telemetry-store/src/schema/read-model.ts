import { sql, type SQL } from 'drizzle-orm';
import { duckDbIdentifier, duckDbIdentifierName, type EventDateRange } from '../duckdb/sql.js';

export type TelemetryTableShape = 'unique-key' | 'append-only';

export const DEDUPED_SPANS_TABLE = duckDbIdentifier('deduped_spans');
export const DEDUPED_LOGS_TABLE = duckDbIdentifier('deduped_logs');
export const DEDUPED_METRICS_TABLE = duckDbIdentifier('deduped_metrics');
export const DEDUPED_TRACE_SUMMARIES_TABLE = duckDbIdentifier('deduped_trace_summaries');

function isAppendOnlyTelemetryTable(shape: TelemetryTableShape): boolean {
  return shape === 'append-only';
}

export function telemetryReadTable(
  shape: TelemetryTableShape,
  uniqueKeyTable: SQL,
  appendOnlyTable: SQL,
): SQL {
  return isAppendOnlyTelemetryTable(shape) ? appendOnlyTable : uniqueKeyTable;
}

export function appendOnlyTelemetryCtes(shape: TelemetryTableShape, ctes: readonly SQL[]): SQL[] {
  return isAppendOnlyTelemetryTable(shape) ? [...ctes] : [];
}

export function telemetryWithClause(ctes: readonly SQL[]): SQL {
  return ctes.length > 0 ? sql`WITH ${sql.join([...ctes], sql`, `)}` : sql``;
}

interface AppendOnlyDedupeScope {
  projectId?: string;
  projectIds?: readonly string[];
  eventDateRange?: EventDateRange;
  timeRange?: {
    column: 'start_ms' | 'time_ms';
    startMs: number;
    endMs: number;
    endInclusive?: boolean;
  };
}

export interface AppendOnlyDedupeCteInput {
  cte: SQL;
  table: SQL;
  selection?: SQL;
  rankedAlias: SQL;
  partitionBy: readonly SQL[];
  orderBy: readonly SQL[];
  conditions: readonly SQL[];
}

export function appendOnlyDedupeCte(input: AppendOnlyDedupeCteInput): SQL {
  return sql`
    ${input.cte} AS (
      SELECT *
      FROM (
        SELECT
          ${input.selection ?? sql`*`},
          row_number() OVER (
            PARTITION BY ${sql.join([...input.partitionBy], sql`, `)}
            ORDER BY ${sql.join([...input.orderBy], sql`, `)}
          ) AS __provon_row_rank
        FROM ${input.table}
        WHERE ${sql.join([...input.conditions], sql` AND `)}
      ) ${input.rankedAlias}
      WHERE __provon_row_rank = 1
    )
  `;
}

export function dedupedSpansCte(input: {
  table: SQL;
  projectId?: string;
  projectIds?: readonly string[];
  eventDateRange?: EventDateRange;
  timeRange?: AppendOnlyDedupeScope['timeRange'];
  traceIds?: readonly string[];
  spanKeys?: readonly { traceId: string; spanId: string }[];
  conversationIds?: readonly string[];
  taskRunIds?: readonly string[];
  /** Extra predicate applied before dedupe ranking to restrict the scanned traces. */
  traceFilter?: SQL;
}): SQL {
  return appendOnlyDedupeCte({
    cte: DEDUPED_SPANS_TABLE,
    table: input.table,
    rankedAlias: sql`ranked_spans`,
    partitionBy: [sql`project_id`, sql`id`],
    orderBy: [sql`ingested_at DESC`, sql`start_ms DESC`, sql`span_id DESC`],
    conditions: [
      ...dedupeScopeConditions(input),
      ...stringSubsetConditions('trace_id', input.traceIds),
      ...spanKeyConditions(input.spanKeys),
      ...stringSubsetConditions('conversation_id', input.conversationIds),
      ...stringSubsetConditions('task_run_id', input.taskRunIds),
      ...(input.traceFilter ? [input.traceFilter] : []),
    ],
  });
}

export function dedupedSpansTableExpression(
  table: string,
  input: {
    projectId: string;
    startMs: number;
    endMs: number;
    eventDateRange: EventDateRange;
  },
): string {
  return appendOnlyDedupeTableExpression(table, {
    partitionBy: ['project_id', 'id'],
    orderBy: ['ingested_at DESC', 'start_ms DESC'],
    sourceFilter: dedupeSourceRangeFilter(input, 'start_ms'),
    rankedAlias: 'ranked_spans',
  });
}

export function dedupedLogsCte(input: {
  table: SQL;
  projectId?: string;
  projectIds?: readonly string[];
  eventDateRange?: EventDateRange;
  timeRange?: AppendOnlyDedupeScope['timeRange'];
}): SQL {
  return appendOnlyDedupeCte({
    cte: DEDUPED_LOGS_TABLE,
    table: input.table,
    rankedAlias: sql`ranked_logs`,
    partitionBy: [sql`project_id`, sql`id`],
    orderBy: [sql`ingested_at DESC`, sql`time_ms DESC`, sql`id DESC`],
    conditions: dedupeScopeConditions(input),
  });
}

export function dedupedMetricsCte(input: {
  table: SQL;
  projectId?: string;
  projectIds?: readonly string[];
  eventDateRange?: EventDateRange;
  timeRange?: AppendOnlyDedupeScope['timeRange'];
}): SQL {
  return appendOnlyDedupeCte({
    cte: DEDUPED_METRICS_TABLE,
    table: input.table,
    rankedAlias: sql`ranked_metrics`,
    partitionBy: [sql`project_id`, sql`id`],
    orderBy: [sql`ingested_at DESC`, sql`time_ms DESC`, sql`id DESC`],
    conditions: dedupeScopeConditions(input),
  });
}

export function dedupedTraceSummariesCte(input: {
  table: SQL;
  projectId?: string;
  projectIds?: readonly string[];
  eventDateRange?: EventDateRange;
  traceIds?: readonly string[];
  conversationIds?: readonly string[];
}): SQL {
  return appendOnlyDedupeCte({
    cte: DEDUPED_TRACE_SUMMARIES_TABLE,
    table: input.table,
    rankedAlias: sql`ranked_trace_summaries`,
    partitionBy: [sql`project_id`, sql`trace_id`],
    orderBy: [
      sql`updated_at DESC`,
      sql`last_ingested_at DESC`,
      sql`started_at DESC`,
      sql`trace_id DESC`,
    ],
    conditions: [
      ...dedupeScopeConditions(input),
      ...stringSubsetConditions('trace_id', input.traceIds),
      ...stringSubsetConditions('conversation_id', input.conversationIds),
    ],
  });
}

export function dedupedTraceSummariesTableExpression(
  table: string,
  input: {
    projectId: string;
    startMs: number;
    endMs: number;
    eventDateRange: EventDateRange;
  },
): string {
  return appendOnlyDedupeTableExpression(table, {
    partitionBy: ['project_id', 'trace_id'],
    orderBy: ['updated_at DESC', 'last_ingested_at DESC', 'started_at DESC'],
    sourceFilter: dedupeSourceRangeFilter(input, 'started_at'),
    rankedAlias: 'ranked_trace_summaries',
  });
}

function duckDbStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function safeIntegerLiteral(value: number, label: string): string {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Dashboard dedupe ${label} must be a safe integer`);
  }
  return String(value);
}

function dedupeSourceRangeFilter(
  input: {
    projectId: string;
    startMs: number;
    endMs: number;
    eventDateRange: EventDateRange;
  },
  timeColumn: 'start_ms' | 'started_at',
): string {
  const conditions = [
    `project_id = ${duckDbStringLiteral(input.projectId)}`,
    `${timeColumn} >= ${safeIntegerLiteral(input.startMs, 'range start')}`,
    `${timeColumn} <= ${safeIntegerLiteral(input.endMs, 'range end')}`,
  ];
  if (input.eventDateRange.startDate) {
    conditions.push(`event_date >= ${duckDbStringLiteral(input.eventDateRange.startDate)}`);
  }
  if (input.eventDateRange.endDate) {
    conditions.push(`event_date <= ${duckDbStringLiteral(input.eventDateRange.endDate)}`);
  }
  return conditions.join('\n        AND ');
}

function dedupeScopeConditions(input: AppendOnlyDedupeScope): SQL[] {
  const conditions = [projectScopeCondition(input)];
  if (input.eventDateRange?.startDate) {
    conditions.push(sql`event_date >= ${input.eventDateRange.startDate}`);
  }
  if (input.eventDateRange?.endDate) {
    conditions.push(sql`event_date <= ${input.eventDateRange.endDate}`);
  }
  if (input.timeRange) {
    const column = sql.raw(input.timeRange.column);
    conditions.push(sql`${column} >= ${input.timeRange.startMs}`);
    conditions.push(
      input.timeRange.endInclusive
        ? sql`${column} <= ${input.timeRange.endMs}`
        : sql`${column} < ${input.timeRange.endMs}`,
    );
  }
  return conditions;
}

function projectScopeCondition(input: AppendOnlyDedupeScope): SQL {
  if (input.projectId !== undefined && input.projectIds === undefined) {
    return sql`project_id = ${input.projectId}`;
  }
  const projectIds = nonEmptyUnique(input.projectIds);
  if (input.projectId === undefined && projectIds.length > 0) {
    return sql`project_id IN (${sql.join(
      projectIds.map((projectId) => sql`${projectId}`),
      sql`, `,
    )})`;
  }
  throw new Error('Append-only dedupe requires exactly one project scope');
}

function spanKeyConditions(
  keys: readonly { traceId: string; spanId: string }[] | undefined,
): SQL[] {
  const unique = new Map<string, { traceId: string; spanId: string }>();
  for (const key of keys ?? []) {
    const traceId = key.traceId.trim();
    const spanId = key.spanId.trim();
    if (traceId && spanId) unique.set(`${traceId}\u0000${spanId}`, { traceId, spanId });
  }
  return unique.size > 0
    ? [
        sql`(${sql.join(
          [...unique.values()].map(
            (key) => sql`(trace_id = ${key.traceId} AND span_id = ${key.spanId})`,
          ),
          sql` OR `,
        )})`,
      ]
    : [];
}

function stringSubsetConditions(column: string, values: readonly string[] | undefined): SQL[] {
  const normalized = nonEmptyUnique(values);
  return normalized.length > 0
    ? [
        sql`${sql.raw(column)} IN (${sql.join(
          normalized.map((value) => sql`${value}`),
          sql`, `,
        )})`,
      ]
    : [];
}

function nonEmptyUnique(values: readonly string[] | undefined): string[] {
  const normalized = [...new Set(values?.map((value) => value.trim()).filter(Boolean) ?? [])];
  return normalized;
}

function appendOnlyDedupeTableExpression(
  table: string,
  opts: {
    partitionBy: readonly string[];
    orderBy: readonly string[];
    sourceFilter: string;
    rankedAlias: string;
  },
): string {
  const safeTable = duckDbIdentifierName(table);
  return `(
    SELECT *
    FROM (
      SELECT
        *,
        row_number() OVER (
          PARTITION BY ${opts.partitionBy.join(', ')}
          ORDER BY ${opts.orderBy.join(', ')}
        ) AS __provon_row_rank
      FROM ${safeTable}
      WHERE ${opts.sourceFilter}
    ) ${opts.rankedAlias}
    WHERE __provon_row_rank = 1
  )`;
}
