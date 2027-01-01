import { SPANS_VIEW } from '@provon/observability/dashboards/registry';
import type {
  DimensionDefinition,
  FilterColumnDefinition,
  MetricDefinition,
  ViewDeclaration,
} from '@provon/observability/dashboards/definition';
import {
  GEN_AI_USAGE_TOKEN_SQL_COLUMNS,
  sumGenAIUsageTokenSql,
  sumOtelTotalTokensSql,
} from '../gen-ai-usage.js';
import { DEFAULT_SPANS_TABLE } from '../../schema/table-names.js';
import { CHECK_ANALYSIS_SCOPE } from '../../traces/analysis-scope.js';

export interface MetricQueryDefinition extends MetricDefinition {
  expression: string;
  /**
   * Optional HAVING clause applied only when the widget has GROUP BY dimensions.
   * References the aggregated `metric_value` alias (e.g. `metric_value > 0`).
   * Used to exclude zero-result groups from breakdowns.
   */
  breakdownHaving?: string;
}

export interface DimensionQueryDefinition extends DimensionDefinition {
  expression: string;
}

export interface FilterColumnQueryDefinition extends FilterColumnDefinition {
  column: string;
}

export interface SpansQueryViewDeclaration extends Omit<
  ViewDeclaration,
  'metrics' | 'dimensions' | 'filterColumns'
> {
  table: string;
  timeColumn: string;
  metrics: Record<string, MetricQueryDefinition>;
  dimensions: Record<string, DimensionQueryDefinition>;
  filterColumns: Record<string, FilterColumnQueryDefinition>;
}

function buildSpansQueryView(input: {
  table: string;
  timeColumn: string;
  metricExpressions: Record<string, string>;
  metricBreakdownHaving?: Record<string, string>;
  dimensionExpressions: Record<string, string>;
  filterColumns: Record<string, string>;
}): SpansQueryViewDeclaration {
  return {
    ...SPANS_VIEW,
    table: input.table,
    timeColumn: input.timeColumn,
    metrics: Object.fromEntries(
      Object.entries(SPANS_VIEW.metrics).map(([id, metric]) => [
        id,
        {
          ...metric,
          expression: input.metricExpressions[id],
          ...(input.metricBreakdownHaving?.[id]
            ? { breakdownHaving: input.metricBreakdownHaving[id] }
            : {}),
        },
      ]),
    ) as Record<string, MetricQueryDefinition>,
    dimensions: Object.fromEntries(
      Object.entries(SPANS_VIEW.dimensions).map(([id, dimension]) => [
        id,
        { ...dimension, expression: input.dimensionExpressions[id] },
      ]),
    ) as Record<string, DimensionQueryDefinition>,
    filterColumns: Object.fromEntries(
      Object.entries(SPANS_VIEW.filterColumns).map(([id, filter]) => [
        id,
        { ...filter, column: input.filterColumns[id] },
      ]),
    ) as Record<string, FilterColumnQueryDefinition>,
  };
}

const LATENCY_MS = 'CASE WHEN end_ms >= start_ms THEN end_ms - start_ms ELSE NULL END';
const ERROR_PREDICATE = `(status = 'ERROR' OR error_type IS NOT NULL) AND scope_name IS DISTINCT FROM '${CHECK_ANALYSIS_SCOPE}'`;
const MODEL_CALL = "lower(coalesce(span_type, '')) IN ('inference', 'embeddings', 'llm')";

export const SPANS_QUERY_VIEW = buildSpansQueryView({
  table: DEFAULT_SPANS_TABLE,
  timeColumn: 'start_ms',
  metricExpressions: {
    total_traces: 'COUNT(DISTINCT trace_id)',
    total_spans: 'COUNT(*)',
    error_count: `COUNT(*) FILTER (WHERE ${ERROR_PREDICATE})`,
    error_rate: `AVG(CASE WHEN ${ERROR_PREDICATE} THEN 1.0 ELSE 0.0 END) * 100.0`,
    avg_latency: `AVG(${LATENCY_MS})`,
    p50_latency: `quantile_cont(${LATENCY_MS}, 0.50)`,
    p95_latency: `quantile_cont(${LATENCY_MS}, 0.95)`,
    p99_latency: `quantile_cont(${LATENCY_MS}, 0.99)`,
    unique_users: 'COUNT(DISTINCT user_id)',
    unique_agents:
      "COUNT(DISTINCT coalesce(agent_name, agent_id)) FILTER (WHERE coalesce(agent_name, agent_id) IS NOT NULL AND coalesce(agent_name, agent_id) != '')",
    total_conversations: 'COUNT(DISTINCT conversation_id)',
    failed_conversations: `COUNT(DISTINCT conversation_id) FILTER (WHERE ${ERROR_PREDICATE})`,
    total_tokens: sumOtelTotalTokensSql(),
    input_tokens: sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens),
    output_tokens: sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.outputTokens),
    model_input_tokens: `COALESCE(SUM(input_tokens) FILTER (WHERE ${MODEL_CALL}), 0)`,
    model_output_tokens: `COALESCE(SUM(output_tokens) FILTER (WHERE ${MODEL_CALL}), 0)`,
    cache_creation_input_tokens: sumGenAIUsageTokenSql(
      GEN_AI_USAGE_TOKEN_SQL_COLUMNS.cacheCreationInputTokens,
    ),
    cache_read_input_tokens: sumGenAIUsageTokenSql(
      GEN_AI_USAGE_TOKEN_SQL_COLUMNS.cacheReadInputTokens,
    ),
    cache_read_ratio: `CASE WHEN ${sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens)} > 0 THEN ${sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.cacheReadInputTokens)} * 1.0 / ${sumGenAIUsageTokenSql(GEN_AI_USAGE_TOKEN_SQL_COLUMNS.inputTokens)} ELSE 0 END`,
    total_cost: 'COALESCE(SUM(coalesce(total_cost_usd, 0)), 0)',
    llm_span_count:
      "COUNT(*) FILTER (WHERE lower(coalesce(span_type, '')) = 'llm' OR provider_name IS NOT NULL OR request_model IS NOT NULL OR response_model IS NOT NULL)",
    tool_span_count:
      "COUNT(*) FILTER (WHERE tool_name IS NOT NULL OR tool_type IS NOT NULL OR lower(coalesce(span_type, '')) = 'tool' OR lower(coalesce(operation_name, '')) = 'execute_tool')",
  },
  metricBreakdownHaving: {
    failed_conversations: 'metric_value > 0',
  },
  dimensionExpressions: {
    model: "coalesce(matched_model_name, response_model, request_model, 'unknown')",
    environment: "coalesce(environment, 'default')",
    user: "coalesce(user_id, 'anonymous')",
    agent: "coalesce(agent_name, agent_id, 'unknown')",
    service: "coalesce(nullif(service_name, ''), 'Unknown service')",
    status: "coalesce(status, 'UNSET')",
    trace_name: "coalesce(name, 'unnamed trace')",
    provider: "coalesce(provider_name, pricing_source, 'unknown')",
    workflow: "coalesce(workflow_name, agent_name, agent_id, 'unknown')",
    tool: "coalesce(tool_name, tool_type, 'unknown')",
    conversation: "coalesce(conversation_id, 'none')",
  },
  filterColumns: {
    name: 'name',
    status: 'status',
    environment: 'environment',
    service_name: 'service_name',
    service_version: 'service_version',
    deployment_environment: 'deployment_environment',
    scope_name: 'scope_name',
    span_type: 'span_type',
    provider_name: 'provider_name',
    request_model: 'request_model',
    response_model: 'response_model',
    agent_id: 'agent_id',
    agent_name: 'agent_name',
    workflow_name: 'workflow_name',
    tool_name: 'tool_name',
    tool_type: 'tool_type',
    data_source_id: 'data_source_id',
    output_type: 'output_type',
    server_address: 'server_address',
    response_id: 'response_id',
    stream: 'stream',
    error_type: 'error_type',
    user_id: 'user_id',
    conversation_id: 'conversation_id',
    operation_name: 'operation_name',
    is_root_span: 'is_root_span',
    matched_model_name: 'matched_model_name',
    pricing_source: 'pricing_source',
    start_ms: 'start_ms',
    end_ms: 'end_ms',
    total_cost_usd: 'total_cost_usd',
    input_tokens: 'input_tokens',
    output_tokens: 'output_tokens',
  },
});
