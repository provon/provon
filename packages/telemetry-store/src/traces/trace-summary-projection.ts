import { sql, type SQL } from 'drizzle-orm';
import { duckDbIdentifier } from '../duckdb/sql.js';
import { TRACE_SUMMARY_WRITABLE_COLUMNS } from '../summaries/writable-rows.js';
import { DIAGNOSTIC_ANALYSIS_SCOPE } from './analysis-scope.js';
import {
  traceIoAnchorColumns,
  traceIoAnchorRanks,
  traceIoAnchorRollups,
  traceRootRanks,
  traceRootRollups,
} from './trace-summary-selection-sql.js';

const WORKFLOW_RUNTIME_SCOPE = sql.raw("'provon.workflow'");

const TOOL_SPAN_PREDICATE = sql`
  lower(coalesce(span_type, '')) = 'tool'
  OR lower(coalesce(operation_name, '')) = 'execute_tool'
  OR tool_name IS NOT NULL
  OR tool_type IS NOT NULL
`;

export interface TraceSummaryProjectionOptions {
  readonly sourceTable: SQL;
  readonly projectId: string;
  readonly traceFilter?: SQL;
  readonly eventDate: SQL;
  readonly arrayAggregate: 'list' | 'array_agg';
}

export function traceSummaryProjection(options: TraceSummaryProjectionOptions): SQL {
  const arrays = traceSummaryArrayAggregates(options.arrayAggregate);
  return sql`
    SELECT
      project_id,
      event_date,
      trace_id,
      coalesce(root_span_id, fallback_root_span_id) AS root_span_id,
      coalesce(root_span_name, fallback_root_span_name) AS root_span_name,
      coalesce(root_span_started_at, started_at) AS root_span_started_at,
      started_at,
      finished_at,
      CASE WHEN finished_at >= started_at THEN finished_at - started_at ELSE NULL END AS duration_ms,
      span_count,
      error_span_count,
      CASE WHEN error_span_count > 0 THEN 'ERROR' ELSE 'OK' END AS status,
      user_id,
      user_hash,
      conversation_id,
      environments,
      types,
      models,
      providers,
      agents,
      workflows,
      tools,
      span_events,
      input_tokens,
      output_tokens,
      reasoning_output_tokens,
      cache_creation_input_tokens,
      cache_read_input_tokens,
      tool_span_count,
      total_cost_usd,
      ${traceIoAnchorColumns()},
      first_ingested_at,
      last_ingested_at,
      last_ingested_at AS updated_at
    FROM (
      SELECT
        project_id,
        ${options.eventDate} AS event_date,
        trace_id,
        min(span_id) AS fallback_root_span_id,
        min(name) AS fallback_root_span_name,
        -- least/greatest across both start and end so inverted timestamps
        -- (end < start) cannot shrink the window, and in-progress spans with
        -- no end still extend the upper bound via their start. Ignore
        -- non-positive timestamps for the lower bound so a zero-start legacy
        -- span cannot pin the whole trace to 1970 when real spans exist.
        coalesce(
          least(
            coalesce(min(CASE WHEN start_ms > 0 THEN start_ms END), min(start_ms)),
            coalesce(
              min(CASE WHEN start_ms > 0 AND end_ms > 0 THEN end_ms END),
              min(start_ms)
            )
          ),
          min(start_ms)
        ) AS started_at,
        coalesce(greatest(max(start_ms), max(end_ms)), max(start_ms)) AS finished_at,
        count(*) AS span_count,
        count(*) FILTER (WHERE (status = 'ERROR' OR error_type IS NOT NULL) AND scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE}) AS error_span_count,
        ${traceRootRollups()},
        min(user_id) FILTER (WHERE user_id IS NOT NULL AND user_id != '') AS user_id,
        min(user_hash) FILTER (WHERE user_hash IS NOT NULL AND user_hash != '') AS user_hash,
        min(conversation_id) FILTER (WHERE conversation_id IS NOT NULL AND conversation_id != '') AS conversation_id,
        ${arrays.environments} AS environments,
        ${arrays.types} AS types,
        ${arrays.models} AS models,
        ${arrays.providers} AS providers,
        ${arrays.agents} AS agents,
        ${arrays.workflows} AS workflows,
        ${arrays.tools} AS tools,
        array_agg(events_json) AS span_events,
        sum(coalesce(input_tokens, 0)) AS input_tokens,
        sum(coalesce(output_tokens, 0)) AS output_tokens,
        sum(coalesce(reasoning_output_tokens, 0)) AS reasoning_output_tokens,
        sum(coalesce(cache_creation_input_tokens, 0)) AS cache_creation_input_tokens,
        sum(coalesce(cache_read_input_tokens, 0)) AS cache_read_input_tokens,
        count(*) FILTER (WHERE ${TOOL_SPAN_PREDICATE}) AS tool_span_count,
        sum(coalesce(total_cost_usd, 0)) AS total_cost_usd,
        ${traceIoAnchorRollups()},
        min(ingested_at) AS first_ingested_at,
        max(ingested_at) AS last_ingested_at
      FROM (
        SELECT
          *,
          ${traceIoAnchorRanks()},
          ${traceRootRanks()}
        FROM ${options.sourceTable}
        WHERE project_id = ${options.projectId}
          ${options.traceFilter ?? sql``}
          AND scope_name IS DISTINCT FROM ${WORKFLOW_RUNTIME_SCOPE}
      ) ranked_trace_spans
      GROUP BY project_id, trace_id
    ) trace_rollups
  `;
}

export function traceSummaryEventDateExpression(): SQL {
  // Keep a real span's persisted UTC day when legacy zero-start spans exist,
  // falling back to the raw minimum when every span is non-positive.
  return sql`coalesce(min(CASE WHEN start_ms > 0 THEN event_date END), min(event_date))`;
}

export function traceSummaryWritableColumnList(): SQL {
  return sql.join(
    TRACE_SUMMARY_WRITABLE_COLUMNS.map((column) => duckDbIdentifier(column)),
    sql`, `,
  );
}

export function textValuesCte(name: string, column: string, values: readonly string[]): SQL {
  const rows = nonEmptyUnique(values).map(
    (value) => sql`SELECT ${value} AS ${duckDbIdentifier(column)}`,
  );
  if (rows.length === 0) {
    throw new Error(`Cannot build empty values CTE: ${name}`);
  }
  return sql`${duckDbIdentifier(name)}(${duckDbIdentifier(column)}) AS (${sql.join(rows, sql` UNION ALL `)})`;
}

export function nonEmptyUnique(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function traceSummaryArrayAggregates(kind: 'list' | 'array_agg'): {
  environments: SQL;
  types: SQL;
  models: SQL;
  providers: SQL;
  agents: SQL;
  workflows: SQL;
  tools: SQL;
} {
  return {
    environments: distinctArray(kind, sql`coalesce(environment, 'default')`),
    types: distinctArrayOrFallback(
      kind,
      sql`span_type`,
      sql`span_type IS NOT NULL AND span_type != ''`,
      sql`'trace'`,
    ),
    models: distinctArrayOrFallback(
      kind,
      sql`coalesce(response_model, request_model)`,
      sql`coalesce(response_model, request_model) IS NOT NULL AND coalesce(response_model, request_model) != ''`,
      sql`'unknown'`,
    ),
    providers: distinctArray(
      kind,
      sql`provider_name`,
      sql`provider_name IS NOT NULL AND provider_name != ''`,
    ),
    agents: distinctArray(
      kind,
      sql`coalesce(agent_name, agent_id)`,
      sql`coalesce(agent_name, agent_id) IS NOT NULL AND coalesce(agent_name, agent_id) != ''`,
    ),
    workflows: distinctArray(
      kind,
      sql`workflow_name`,
      sql`workflow_name IS NOT NULL AND workflow_name != ''`,
    ),
    tools: distinctArray(
      kind,
      sql`coalesce(tool_name, tool_type)`,
      sql`coalesce(tool_name, tool_type) IS NOT NULL AND coalesce(tool_name, tool_type) != ''`,
    ),
  };
}

function distinctArray(kind: 'list' | 'array_agg', expression: SQL, filter?: SQL): SQL {
  const aggregate =
    kind === 'list' ? sql`list(DISTINCT ${expression})` : sql`array_agg(DISTINCT ${expression})`;
  return filter ? sql`${aggregate} FILTER (WHERE ${filter})` : aggregate;
}

function distinctArrayOrFallback(
  kind: 'list' | 'array_agg',
  expression: SQL,
  filter: SQL,
  fallback: SQL,
): SQL {
  return sql`CASE
    WHEN count(*) FILTER (WHERE ${filter}) > 0 THEN ${distinctArray(kind, expression, filter)}
    ELSE ${distinctArray(kind, fallback)}
  END`;
}
