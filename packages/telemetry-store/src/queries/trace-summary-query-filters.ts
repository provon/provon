import { isGuardrailPluginId } from '@provon/observability/guardrails/hits';
import { guardrailHitCount } from './guardrail-hits.js';
import { sql, type SQL } from 'drizzle-orm';
import type {
  ListTraceOptions,
  TraceRangeBounds,
  TraceSearchType,
} from '@provon/observability/trace-summary/query-service';
import { duckDbContains, duckDbIdentifier, eventDateRangeFromMs } from '../duckdb/sql.js';
import { compileFilterStateToDuckDb, type FilterColumnSqlMap } from './filter-compiler.js';
import { duckDbTelemetrySqlDialect, type TelemetrySqlDialect } from '../sql/dialect.js';

export const TRACE_FILTER_COLUMN_SQL: FilterColumnSqlMap = {
  guardrail_rules: {
    contains: (value, dialect) =>
      isGuardrailPluginId(value)
        ? sql`${guardrailHitCount(sql`guardrail_hits`, value, dialect)} > 0`
        : sql`FALSE`,
  },
  environment: 'environments',
  environments: 'environments',
  type: 'types',
  types: 'types',
  name: 'root_span_name',
  root_span_name: 'root_span_name',
  root_span_id: 'root_span_id',
  trace_id: 'trace_id',
  status: 'status',
  duration_ms: 'duration_ms',
  span_count: 'span_count',
  error_span_count: 'error_span_count',
  model: 'models',
  models: 'models',
  provider: 'providers',
  providers: 'providers',
  agent: 'agents',
  agents: 'agents',
  workflow: 'workflows',
  workflows: 'workflows',
  userId: 'user_id',
  user_id: 'user_id',
  user_hash: 'user_hash',
  conversationId: 'conversation_id',
  conversation_id: 'conversation_id',
  input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  total_tokens: 'total_tokens',
  reasoning_output_tokens: 'reasoning_output_tokens',
  cache_creation_input_tokens: 'cache_creation_input_tokens',
  cache_read_input_tokens: 'cache_read_input_tokens',
  total_cost_usd: 'total_cost_usd',
  input_preview: 'input_preview',
  output_preview: 'output_preview',
  root_span_started_at: 'root_span_started_at',
  started_at: 'started_at',
  finished_at: 'finished_at',
  first_ingested_at: 'first_ingested_at',
  last_ingested_at: 'last_ingested_at',
  updated_at: 'updated_at',
};

export const CONVERSATION_FILTER_COLUMN_SQL: FilterColumnSqlMap = {
  model: 'models',
  status: 'status',
  userId: 'user_ids',
  conversationId: 'conversation_id',
  duration_ms: 'duration_ms',
  total_cost_usd: 'total_cost_usd',
  total_tokens: 'total_tokens',
  input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  trace_count: 'trace_count',
  span_count: 'span_count',
  error_span_count: 'error_span_count',
  started_at: 'started_at',
  finished_at: 'finished_at',
};

export const USER_FILTER_COLUMN_SQL: FilterColumnSqlMap = {
  environment: 'environments',
  model: 'models',
  userId: 'user_id',
};

/** A trace counts as failed when its rollup status or any span reports an error. */
export const traceErrorCondition = sql`(lower(status) = 'error' OR error_span_count > 0)`;

export function traceSummaryFilters(
  opts: ListTraceOptions,
  dialect: TelemetrySqlDialect = duckDbTelemetrySqlDialect,
  columnMap: FilterColumnSqlMap = TRACE_FILTER_COLUMN_SQL,
): SQL[] {
  const conditions: SQL[] = [];
  const rangeCondition = traceSummaryRangeCondition(opts.range);
  if (rangeCondition) conditions.push(rangeCondition);
  const filterCondition = compileFilterStateToDuckDb(opts.filters, columnMap, dialect);
  if (filterCondition) conditions.push(filterCondition);
  conditions.push(traceLevelCondition(opts.level));
  if (opts.issue === 'errors') conditions.push(traceErrorCondition);
  if (opts.issue === 'guardrails') conditions.push(traceGuardrailCondition(dialect));
  return conditions;
}

export function traceGuardrailCondition(dialect: TelemetrySqlDialect): SQL {
  return dialect.name === 'basin-sql'
    ? sql`coalesce(json_length(guardrail_hits), 0) > 0`
    : sql`coalesce(array_length(json_keys(guardrail_hits)), 0) > 0`;
}

export function traceIdsCondition(traceIds: readonly string[] | undefined): SQL | null {
  const uniqueTraceIds = [...new Set(traceIds?.map((id) => id.trim()).filter(Boolean) ?? [])];
  if (uniqueTraceIds.length === 0) return null;
  return sql`trace_id IN (${sql.join(
    uniqueTraceIds.map((traceId) => sql`${traceId}`),
    sql`, `,
  )})`;
}

export function traceSummaryRangeCondition(range: TraceRangeBounds | undefined): SQL | null {
  if (!range) return null;
  const eventDateRange = eventDateRangeFromMs(range.startMs, range.endMs);
  return sql`started_at >= ${range.startMs} AND started_at <= ${range.endMs} AND event_date >= ${eventDateRange.startDate} AND event_date <= ${eventDateRange.endDate}`;
}

export function traceLevelCondition(levels: string[] | undefined): SQL {
  const normalized = new Set(levels?.map((level) => level.toLowerCase()) ?? []);
  const includeError = normalized.has('error');
  const includeOk = normalized.has('ok');
  const includeUnknown = normalized.has('unknown');
  if (normalized.size === 0 || (includeError && includeOk && includeUnknown)) return sql`TRUE`;
  if (includeError && !includeOk && !includeUnknown) return sql`error_span_count > 0`;
  if (!includeError && (includeOk || includeUnknown)) return sql`error_span_count = 0`;
  return sql`TRUE`;
}

export interface DuckDbTraceSummarySearchCondition {
  hasSearch: boolean;
  summaryQuery: SQL | null;
  spanQuery: SQL | null;
}

const TRACE_SUMMARY_EQUALITY_COLUMNS_BY_TYPE: Partial<Record<TraceSearchType, string>> = {
  'trace-id': 'trace_id',
  'user-id': 'user_id',
  'conversation-id': 'conversation_id',
};

const TRACE_SPAN_EQUALITY_COLUMNS_BY_TYPE: Partial<Record<TraceSearchType, string>> = {
  'trace-id': 'trace_id',
  'span-id': 'span_id',
  'user-id': 'user_id',
  'conversation-id': 'conversation_id',
};

const TRACE_SPAN_TEXT_COLUMNS_BY_TYPE: Partial<Record<TraceSearchType, readonly string[]>> = {
  'span-name': ['name'],
  'operation-name': ['operation_name'],
  content: ['input_preview', 'output_preview'],
  input: ['input_preview'],
  output: ['output_preview'],
};

export function duckDbTraceSummarySearchCondition(
  search: string | undefined,
  searchType: TraceSearchType[] | undefined,
): DuckDbTraceSummarySearchCondition {
  const trimmed = search?.trim();
  if (!trimmed) return { hasSearch: false, summaryQuery: null, spanQuery: null };

  const activeTypes: readonly TraceSearchType[] =
    searchType && searchType.length > 0 ? searchType : ['trace-id'];
  const summaryConditions: SQL[] = [];
  const spanConditions: SQL[] = [];

  for (const type of activeTypes) {
    const summaryColumn = TRACE_SUMMARY_EQUALITY_COLUMNS_BY_TYPE[type];
    if (summaryColumn) summaryConditions.push(duckDbEquals(summaryColumn, trimmed));
    if (type === 'span-id') spanConditions.push(duckDbEquals('span_id', trimmed));
    const textColumns = TRACE_SPAN_TEXT_COLUMNS_BY_TYPE[type];
    if (textColumns) {
      spanConditions.push(...textColumns.map((column) => duckDbContains(column, trimmed)));
    }
  }

  return {
    hasSearch: summaryConditions.length > 0 || spanConditions.length > 0,
    summaryQuery:
      summaryConditions.length > 0 ? sql`(${sql.join(summaryConditions, sql` OR `)})` : null,
    spanQuery: spanConditions.length > 0 ? sql`AND (${sql.join(spanConditions, sql` OR `)})` : null,
  };
}

export function duckDbTraceSpanSearchCondition(
  search: string | undefined,
  searchType: TraceSearchType[] | undefined,
): { hasSearch: boolean; query: SQL } {
  const trimmed = search?.trim();
  if (!trimmed) return { hasSearch: false, query: sql`` };

  const activeTypes: readonly TraceSearchType[] =
    searchType && searchType.length > 0 ? searchType : ['trace-id'];
  const conditions: SQL[] = [];

  for (const type of activeTypes) {
    const equalityColumn = TRACE_SPAN_EQUALITY_COLUMNS_BY_TYPE[type];
    if (equalityColumn) conditions.push(duckDbEquals(equalityColumn, trimmed));
    const textColumns = TRACE_SPAN_TEXT_COLUMNS_BY_TYPE[type];
    if (textColumns) {
      conditions.push(...textColumns.map((column) => duckDbContains(column, trimmed)));
    }
  }

  return {
    hasSearch: conditions.length > 0,
    query: conditions.length > 0 ? sql`AND (${sql.join(conditions, sql` OR `)})` : sql``,
  };
}

function duckDbEquals(column: string, value: string): SQL {
  return sql`${duckDbIdentifier(column)} = ${value}`;
}
