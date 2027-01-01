import { describe, expect, it } from 'vitest';

import type { DashboardQueryWidgetDefinition } from '@provon/observability/dashboards/query-service';
import type { TelemetryQueryExecutor } from '../../sql/query-executor.js';
import { basinSqlTelemetrySqlDialect } from '../../sql/dialect.js';
import {
  chooseDashboardTimeBucket,
  compileWidgetSql,
  executeWidgetQueryWithPriorRange,
} from './dashboard-query-compiler.js';
import { DuckDBTelemetryDashboardQueryService } from './dashboard-query-service.js';

const TEST_PROJECT_ID = 'protest';

describe('chooseDashboardTimeBucket', () => {
  it('keeps the requested hour grain when the bounded extent fits', () => {
    const startMs = 1_788_345_041_887;
    const endMs = 1_793_538_252_274;

    expect(chooseDashboardTimeBucket('hour', startMs, endMs)).toBe('hour');
  });

  it('coarsens only when a very wide bounded extent exceeds the filled-series limit', () => {
    expect(chooseDashboardTimeBucket('hour', 1, 10_000_000_000_000)).toBe('month');
  });

  it('never chooses a finer grain than the widget requested', () => {
    expect(chooseDashboardTimeBucket('day', 1, 2)).toBe('day');
  });
});

describe('compileWidgetSql', () => {
  it('uses the same span-time and cost columns for grouped and total agent spend', () => {
    const query = {
      view: 'spans',
      shape: 'timeseries',
      metric: 'total_cost',
      timeBucket: 'hour',
      timeBasis: 'span_start',
    } as const;
    for (const dimensions of [undefined, ['service']]) {
      const compiled = compileWidgetSql(TEST_PROJECT_ID, 3600000, 7200000, {
        id: 'spend',
        title: 'Spend',
        query: { ...query, dimensions },
      });
      expect(compiled.source).toBe('spans');
      expect(compiled.sql).toContain('CAST(start_ms AS BIGINT)');
      expect(compiled.sql).toContain('SUM(coalesce(total_cost_usd, 0))');
      if (dimensions) expect(compiled.sql).toContain("nullif(service_name, '')");
    }
  });

  it('counts tokens from model calls and keeps invocation aggregates out of hourly usage', () => {
    const compiled = compileWidgetSql(TEST_PROJECT_ID, 3600000, 7200000, {
      id: 'input',
      title: 'Input tokens',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'model_input_tokens',
        timeBucket: 'hour',
      },
    });
    expect(compiled.source).toBe('spans');
    expect(compiled.sql).toContain(
      "SUM(input_tokens) FILTER (WHERE lower(coalesce(span_type, '')) IN ('inference', 'embeddings', 'llm'))",
    );
  });

  it('emits numbered placeholders matching the bound parameter list', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_total_traces',
      title: 'Total Traces',
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'total_traces',
        filters: [{ column: 'status', operator: 'eq', value: 'ERROR' }],
      },
    });

    expect(compiled.sql).toContain('project_id = $1');
    expect(compiled.sql).toContain('status = $6');
    expect(compiled.sql).not.toContain('?');
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01', 'ERROR']);
  });

  it('uses trace summaries for aggregate widgets when the query can be answered from rollups', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_total_cost_by_model',
      title: 'Cost by Model',
      query: {
        view: 'spans',
        shape: 'breakdown',
        metric: 'total_cost',
        dimensions: ['model'],
        filters: [{ column: 'environment', operator: 'eq', value: 'production' }],
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain('list_contains(environments, CAST($6 AS VARCHAR))');
    expect(compiled.sql).not.toContain('FROM spans');
    expect(compiled.params).toEqual([
      'default',
      1000,
      2000,
      '1970-01-01',
      '1970-01-01',
      'production',
    ]);
  });

  it('uses Basin SQL array and percentile syntax when the R2 dialect is selected', () => {
    const filtered = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_total_cost_by_model',
        title: 'Cost by Model',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_cost',
          dimensions: ['model'],
          filters: [{ column: 'environment', operator: 'eq', value: 'production' }],
        },
      },
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );
    const percentile = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_p95_latency',
        title: 'P95 Latency',
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'p95_latency',
        },
      },
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );

    expect(filtered.sql).toContain(
      `contains(coalesce(environments, ''), concat('"', CAST($6 AS VARCHAR), '"'))`,
    );
    expect(filtered.sql).not.toContain('array_has');
    expect(filtered.sql).not.toContain('list_contains');
    expect(percentile.sql).toContain('PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)');
    expect(percentile.sql).not.toContain('quantile_cont');
  });

  it('projects each Basin SQL dimension expression only once', () => {
    const toolDistribution = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_tool_call_distribution',
        title: 'Agent Tool Call Distribution',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'tool_span_count',
          dimensions: ['tool'],
          filters: [{ column: 'tool_name', operator: 'neq', value: null }],
          timeBucket: 'hour',
        },
      },
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );
    const summaryDimensions = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_summary_dimensions',
        title: 'Summary Dimensions',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'avg_latency',
          dimensions: ['model', 'environment', 'agent', 'provider', 'workflow', 'tool'],
        },
      },
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );
    const toolExpression = "coalesce(json_get_str(tools, 0), 'unknown')";
    const summaryExpressions = [
      "coalesce(json_get_str(models, 0), 'unknown')",
      "coalesce(json_get_str(environments, 0), 'default')",
      "coalesce(json_get_str(agents, 0), 'unknown')",
      "coalesce(json_get_str(providers, 0), 'unknown')",
      "coalesce(json_get_str(workflows, 0), 'unknown')",
      "coalesce(json_get_str(tools, 0), 'unknown')",
    ];

    expect(toolDistribution.sql.split(toolExpression)).toHaveLength(2);
    expect(toolDistribution.sql).toContain(`${toolExpression} AS dimension_0_key`);
    expect(toolDistribution.sql).toContain('GROUP BY time_key, dimension_0_key');
    for (const [index, expression] of summaryExpressions.entries()) {
      expect(summaryDimensions.sql.split(expression)).toHaveLength(2);
      expect(summaryDimensions.sql).toContain(`${expression} AS dimension_${index}_key`);
    }
    expect(summaryDimensions.sql).toContain(
      'GROUP BY dimension_0_key, dimension_1_key, dimension_2_key, dimension_3_key, dimension_4_key, dimension_5_key',
    );
    expect(toolDistribution.sql).not.toContain('AS group_key');
    expect(summaryDimensions.sql).not.toContain('AS group_key');
  });

  it('emits the failed_conversations SQL filter for ERROR conversations', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_failed_sessions',
        title: 'Failed Sessions',
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'failed_conversations',
        },
      },
      { spansTable: 'spans', readModel: 'append-only-spans' },
    );

    expect(compiled.sql).toContain(
      "COUNT(DISTINCT conversation_id) FILTER (WHERE (status = 'ERROR' OR error_type IS NOT NULL) AND scope_name IS DISTINCT FROM 'provon.checks')",
    );
  });

  it('emits failed_conversations as a breakdown metric by conversation with HAVING > 0', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_failing_sessions',
        title: 'Failing Sessions',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'failed_conversations',
          dimensions: ['conversation'],
          limit: 5,
        },
      },
      { spansTable: 'spans', readModel: 'append-only-spans' },
    );

    expect(compiled.sql).toContain(
      "COUNT(DISTINCT conversation_id) FILTER (WHERE (status = 'ERROR' OR error_type IS NOT NULL) AND scope_name IS DISTINCT FROM 'provon.checks') AS metric_value",
    );
    expect(compiled.sql).toContain('conversation_id');
    expect(compiled.sql).toContain('HAVING metric_value > 0');
  });

  it('summary path supports failed_conversations breakdown with HAVING > 0', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_failing_sessions_summary',
        title: 'Failing Sessions',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'failed_conversations',
          dimensions: ['conversation'],
          limit: 5,
        },
      },
      { readModel: 'summaries' },
    );

    expect(compiled.sql).toContain(
      'COUNT(DISTINCT conversation_id) FILTER (WHERE error_span_count > 0',
    );
    expect(compiled.sql).toContain('HAVING metric_value > 0');
  });

  it('other breakdown metrics do not get a HAVING clause', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_cost_by_model',
        title: 'Spend by Model',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_cost',
          dimensions: ['model'],
          limit: 10,
        },
      },
      { spansTable: 'spans', readModel: 'append-only-spans' },
    );

    expect(compiled.sql).not.toContain('HAVING');
  });

  it('dedupes append-only trace summaries for summary dashboard aggregates', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_total_cost_by_model',
        title: 'Cost by Model',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_cost',
          dimensions: ['model'],
        },
      },
      {
        readModel: 'summaries',
        summaryTableShape: 'append-only',
        traceSummariesTable: 'provon.trace_summaries',
        sqlDialect: basinSqlTelemetrySqlDialect,
      },
    );

    expect(compiled.sql).toContain('row_number() OVER');
    expect(compiled.sql).toContain('PARTITION BY project_id, trace_id');
    expect(compiled.sql).toContain('FROM "provon"."trace_summaries"');
    expect(compiled.sql).toContain("WHERE project_id = 'default'");
    const rankedInput = compiled.sql.slice(
      compiled.sql.indexOf('row_number() OVER'),
      compiled.sql.indexOf(') ranked_summary_rows'),
    );
    expect(rankedInput).toContain('started_at >= 1000');
    expect(rankedInput).toContain('started_at <= 2000');
    expect(rankedInput).toContain("event_date >= '1970-01-01'");
    expect(rankedInput).toContain("event_date <= '1970-01-01'");
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01']);
  });

  it('uses deduped spans instead of summaries for append-only span dashboards', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_total_traces',
        title: 'Total Traces',
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'total_traces',
        },
      },
      {
        spansTable: 'provon.spans',
        readModel: 'append-only-spans',
        sqlDialect: basinSqlTelemetrySqlDialect,
      },
    );

    expect(compiled.sql).toContain('row_number() OVER');
    expect(compiled.sql).toContain('FROM "provon"."spans"');
    expect(compiled.sql).toContain("WHERE project_id = 'default'");
    expect(compiled.sql).not.toContain('trace_summaries');
    const rankedInput = compiled.sql.slice(
      compiled.sql.indexOf('row_number() OVER'),
      compiled.sql.indexOf(') ranked_spans'),
    );
    expect(rankedInput).toContain('start_ms >= 1000');
    expect(rankedInput).toContain('start_ms <= 2000');
    expect(rankedInput).toContain("event_date >= '1970-01-01'");
    expect(rankedInput).toContain("event_date <= '1970-01-01'");
    expect(compiled.params).toEqual(['default', 1000, 2000]);
  });

  it('escapes append-only dedupe literals without changing outer placeholder order', () => {
    const projectId = "tenant' OR TRUE --";
    const compiled = compileWidgetSql(
      projectId,
      1000,
      2000,
      {
        id: 'widget_safe_dedupe_scope',
        title: 'Safe dedupe scope',
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'total_traces',
          filters: [{ column: 'status', operator: 'eq', value: 'ERROR' }],
        },
      },
      { spansTable: 'provon.spans', readModel: 'append-only-spans' },
    );

    expect(compiled.sql).toContain("project_id = 'tenant'' OR TRUE --'");
    expect(compiled.sql).toContain('project_id = $1 AND start_ms >= $2 AND start_ms <= $3');
    expect(compiled.sql).toContain('status = $4');
    expect(compiled.params).toEqual([projectId, 1000, 2000, 'ERROR']);
  });

  it('normalizes summary total metrics to zero when no rows match', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_total_tokens',
      title: 'Total Tokens',
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'total_tokens',
      },
    });

    expect(compiled.sql).toContain(
      'COALESCE(SUM(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0) AS metric_value',
    );
  });

  it('keeps summary rates null when there is no denominator', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_error_rate',
      title: 'Error Rate',
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'error_rate',
      },
    });

    expect(compiled.sql).toContain('THEN NULL');
    expect(compiled.sql).toContain('COALESCE(SUM(span_count), 0) = 0');
  });

  it('uses trace summaries for supported filled timeseries widgets', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_errors_by_status_over_time',
      title: 'Errors by Status over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
        dimensions: ['status'],
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain(
      'FROM range(CAST(0 AS BIGINT), CAST(3600000 AS BIGINT), CAST(3600000 AS BIGINT))',
    );
    expect(compiled.sql).toContain("coalesce(status, 'UNSET') AS dimension_0_key");
    expect(compiled.sql).not.toContain('FROM spans');
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01']);
  });

  it('uses unfilled trace summary aggregates for Basin SQL timeseries widgets', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_errors_by_status_over_time',
        title: 'Errors by Status over Time',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'error_count',
          timeBucket: 'hour',
          dimensions: ['status'],
        },
      },
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).not.toContain('FROM range(');
    expect(compiled.sql).not.toContain('CROSS JOIN');
    expect(compiled.sql).toContain('started_at >= $2');
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01']);
  });

  it('dedupes append-only trace summaries for summary dashboard time series', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_errors_by_status_over_time',
        title: 'Errors by Status over Time',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'error_count',
          timeBucket: 'hour',
          dimensions: ['status'],
        },
      },
      {
        readModel: 'summaries',
        summaryTableShape: 'append-only',
        traceSummariesTable: 'provon.trace_summaries',
      },
    );

    expect(compiled.sql).toContain('row_number() OVER');
    expect(compiled.sql).toContain('PARTITION BY project_id, trace_id');
    expect(compiled.sql).toContain('FROM "provon"."trace_summaries"');
    expect(compiled.sql).toContain("WHERE project_id = 'default'");
    const rankedInput = compiled.sql.slice(
      compiled.sql.indexOf('row_number() OVER'),
      compiled.sql.indexOf(') ranked_summary_rows'),
    );
    expect(rankedInput).toContain('started_at >= 1000');
    expect(rankedInput).toContain('started_at <= 2000');
    expect(rankedInput).toContain("event_date >= '1970-01-01'");
    expect(rankedInput).toContain("event_date <= '1970-01-01'");
  });

  it('uses trace summaries for provider timeseries widgets', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_spans_by_provider',
      title: 'Spans by Provider',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'total_spans',
        timeBucket: 'hour',
        dimensions: ['provider'],
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain("coalesce(providers[1], 'unknown') AS dimension_0_key");
    expect(compiled.sql).not.toContain('FROM spans');
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01']);
  });

  it('uses trace summaries for no-dimension timeseries widgets with supported summary filters', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_spans_over_time_for_environment',
      title: 'Spans over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'total_spans',
        timeBucket: 'hour',
        filters: [{ column: 'environment', operator: 'eq', value: 'production' }],
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain('list_contains(environments, CAST($6 AS VARCHAR))');
    expect(compiled.sql).not.toContain('FROM spans');
    expect(compiled.params).toEqual([
      'default',
      1000,
      2000,
      '1970-01-01',
      '1970-01-01',
      'production',
    ]);
  });

  it('only fills no-dimension timeseries buckets when telemetry exists in the range', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_latency_trend',
      title: 'Latency Trend',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'p95_latency',
        timeBucket: 'hour',
      },
    });

    expect(compiled.sql).toContain('has_data AS');
    expect(compiled.sql).toContain('CROSS JOIN has_data');
    expect(compiled.sql).toContain('LEFT JOIN aggregated');
  });

  it('falls back to spans when filters are not covered by materialized buckets or summaries', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_errors_over_time',
      title: 'Errors over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
        dimensions: ['status'],
        filters: [{ column: 'service_name', operator: 'contains', value: 'api' }],
      },
    });

    expect(compiled.sql).toContain('FROM spans');
    expect(compiled.sql).toContain('service_name LIKE $4');
  });

  it('compiles tool call distribution from trace summary tool rollups', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_tool_call_distribution',
      title: 'Agent Tool Call Distribution',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'tool_span_count',
        dimensions: ['tool'],
        filters: [{ column: 'tool_name', operator: 'neq', value: null }],
        timeBucket: 'hour',
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain("coalesce(tools[1], 'unknown') AS dimension_0_key");
    expect(compiled.sql).toContain('coalesce(array_length(tools), 0) > 0');
    expect(compiled.sql).toContain('COALESCE(SUM(tool_span_count), 0) AS metric_value');
    expect(compiled.sql).not.toContain('FROM spans');
    expect(compiled.params).toEqual(['default', 1000, 2000, '1970-01-01', '1970-01-01']);
  });

  it('still answers tool distribution from raw spans when only spans are available', () => {
    const compiled = compileWidgetSql(
      'default',
      1000,
      2000,
      {
        id: 'widget_tool_call_distribution',
        title: 'Agent Tool Call Distribution',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'tool_span_count',
          dimensions: ['tool'],
          filters: [{ column: 'tool_name', operator: 'neq', value: null }],
          timeBucket: 'hour',
        },
      },
      { readModel: 'append-only-spans', spansTable: 'spans' },
    );

    expect(compiled.sql).toContain('FROM "spans"');
    expect(compiled.sql).toContain("coalesce(tool_name, tool_type, 'unknown') AS dimension_0_key");
    expect(compiled.sql).toContain('tool_name IS NOT NULL');
    expect(compiled.sql).toContain('COUNT(*) FILTER');
  });

  it('inlines bucket range literals before query filter placeholders for filled timeseries widgets', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_errors_over_time',
      title: 'Errors over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
        dimensions: ['status'],
        filters: [{ column: 'service_name', operator: 'contains', value: 'api' }],
      },
    });

    expect(compiled.sql).toContain(
      'FROM range(CAST(0 AS BIGINT), CAST(3600000 AS BIGINT), CAST(3600000 AS BIGINT))',
    );
    expect(compiled.sql).toContain('project_id = $1');
    expect(compiled.sql).toContain('service_name LIKE $4');
    expect(compiled.sql).toContain('% 3600000');
    expect(compiled.sql).not.toMatch(/\/ 3600000\) \* 3600000/);
    expect(compiled.sql).not.toContain('?');
    expect(compiled.params).toEqual(['default', 1000, 2000, '%api%']);
  });

  it('caps filled timeseries dimension series to bound the padded result size', () => {
    const startMs = 3_600_000;
    const endMs = startMs + 30 * 24 * 3_600_000;
    const compiled = compileWidgetSql('default', startMs, endMs, {
      id: 'widget_errors_over_time',
      title: 'Errors over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
        dimensions: ['status'],
        limit: 1000,
      },
    });

    expect(compiled.sql).toContain('LIMIT 13');
  });

  it('rejects time series ranges that would generate too many buckets', () => {
    expect(() =>
      compileWidgetSql('default', 1, 253_402_300_799_999, {
        id: 'widget_unbounded_range',
        title: 'Unbounded Range',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'error_count',
          timeBucket: 'hour',
        },
      }),
    ).toThrow(/10,000-bucket limit/);
  });

  it('adds a hard row limit for unfilled timeseries widgets with a wide range', () => {
    const compiled = compileWidgetSql('default', 0, 2_000, {
      id: 'widget_errors_wide_range',
      title: 'Errors over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
        dimensions: ['status'],
      },
    });

    expect(compiled.sql).toContain('LIMIT 5000');
  });

  it('uses trace summaries for high-cardinality conversation series', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_conversation_traces',
      title: 'Traces by Conversation',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'total_traces',
        timeBucket: 'hour',
        dimensions: ['conversation'],
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).not.toContain('FROM time_bucket_aggregates');
    expect(compiled.sql).toContain("coalesce(conversation_id, 'none') AS dimension_0_key");
  });

  it('compiles rank bar widgets as aggregate breakdowns', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_tokens_by_model_rank',
      title: 'Tokens by Model',
      query: {
        view: 'spans',
        shape: 'breakdown',
        metric: 'total_tokens',
        dimensions: ['model'],
        sort: { field: 'metric_value', direction: 'desc' },
        limit: 6,
      },
    });

    expect(compiled.sql).toContain('FROM trace_summaries');
    expect(compiled.sql).toContain("coalesce(models[1], 'unknown') AS dimension_0_key");
    expect(compiled.sql).toContain('ORDER BY metric_value DESC');
    expect(compiled.sql).toContain('LIMIT 6');
    expect(compiled.sql).not.toContain('time_key');
  });

  it('compiles unique agent KPI from raw spans', () => {
    const compiled = compileWidgetSql('default', 1000, 2000, {
      id: 'widget_unique_agents',
      title: 'AI Clients',
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'unique_agents',
        filters: [{ column: 'environment', operator: 'eq', value: 'ai-agents-cost' }],
      },
    });

    expect(compiled.sql).toContain('FROM spans');
    expect(compiled.sql).toContain('COUNT(DISTINCT coalesce(agent_name, agent_id))');
    expect(compiled.sql).toContain('environment = $4');
  });

  it('rejects invalid runtime enum values before SQL compilation', () => {
    const baseWidget: DashboardQueryWidgetDefinition = {
      id: 'widget_errors_by_status',
      title: 'Errors by Status',
      query: {
        view: 'spans',
        shape: 'breakdown',
        metric: 'error_count',
        dimensions: ['status'],
      },
    };

    expect(() =>
      compileWidgetSql('default', 1000, 2000, {
        ...baseWidget,
        query: {
          ...baseWidget.query,
          shape: 'pivot' as DashboardQueryWidgetDefinition['query']['shape'],
        },
      }),
    ).toThrow('Unknown widget query shape: pivot');

    expect(() =>
      compileWidgetSql('default', 1000, 2000, {
        ...baseWidget,
        query: {
          ...baseWidget.query,
          shape: 'timeseries',
          timeBucket: 'quarter' as DashboardQueryWidgetDefinition['query']['timeBucket'],
        },
      }),
    ).toThrow('Unknown time bucket: quarter');

    expect(() =>
      compileWidgetSql('default', 1000, 2000, {
        ...baseWidget,
        query: {
          ...baseWidget.query,
          filters: [{ column: 'status', operator: 'matches' as never, value: 'ERROR' }],
        },
      }),
    ).toThrow('Unknown filter operator for status: matches');

    expect(() =>
      compileWidgetSql('default', 1000, 2000, {
        ...baseWidget,
        query: {
          ...baseWidget.query,
          sort: {
            field: 'metric_value',
            direction: 'desc; DROP TABLE spans; --' as never,
          },
        },
      }),
    ).toThrow('Unknown sort direction: desc; DROP TABLE spans; --');
  });
});

describe('executeWidgetQueryWithPriorRange', () => {
  it('runs current and prior range queries concurrently to halve trend latency', async () => {
    let activeQueries = 0;
    let maxActiveQueries = 0;
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        activeQueries += 1;
        maxActiveQueries = Math.max(maxActiveQueries, activeQueries);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeQueries -= 1;
        return { rows: [{ metric_value: 1 }] as T[] };
      },
    };

    await executeWidgetQueryWithPriorRange(executor, 'default', 1000, 2000, {
      id: 'widget_total_traces',
      title: 'Total Traces',
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'total_traces',
      },
    });

    expect(maxActiveQueries).toBe(2);
  });

  it('skips prior range queries for non-metric widgets', async () => {
    let queryCount = 0;
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        queryCount += 1;
        return { rows: [{ time_key: 1000, metric_value: 1 }] as T[] };
      },
    };

    const result = await executeWidgetQueryWithPriorRange(executor, 'default', 1000, 2000, {
      id: 'widget_errors_over_time',
      title: 'Errors over Time',
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'error_count',
        timeBucket: 'hour',
      },
    });

    expect(queryCount).toBe(1);
    expect(result.trend).toBeNull();
  });

  it('fills Basin SQL timeseries buckets in application code', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        return { rows: [{ time_key: 3_600_000, metric_value: 3 }] as T[] };
      },
    };

    const result = await executeWidgetQueryWithPriorRange(
      executor,
      'default',
      1000,
      7_200_000,
      {
        id: 'widget_errors_over_time',
        title: 'Errors over Time',
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'error_count',
          timeBucket: 'hour',
        },
      },
      {},
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );

    expect(result.rows).toEqual([
      { time_key: 0, metric_value: 0 },
      { time_key: 3_600_000, metric_value: 3 },
      { time_key: 7_200_000, metric_value: 0 },
    ]);
  });

  it('derives presentation group keys from dimension aliases after query execution', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        return {
          rows: [{ dimension_0_key: 'planner', metric_value: 42 }] as T[],
        };
      },
    };

    const result = await executeWidgetQueryWithPriorRange(
      executor,
      'default',
      1000,
      2000,
      {
        id: 'widget_top_agents',
        title: 'Top Agents',
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'avg_latency',
          dimensions: ['agent'],
        },
      },
      {},
      { sqlDialect: basinSqlTelemetrySqlDialect },
    );

    expect(result.rows).toEqual([
      {
        dimension_0_key: 'planner',
        group_key: 'planner',
        metric_value: 42,
      },
    ]);
  });
});

describe('DuckDBTelemetryDashboardQueryService', () => {
  it('runs the whole widget set as one warehouse statement and still streams each result', async () => {
    const statements: string[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query) {
        statements.push(query.sql);
        return {
          rows: [0, 1, 2].map(
            (index) => ({ unit_key: `w${index}`, time_key: 1000, metric_value: 1 }) as T,
          ),
        };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });
    const streamedWidgetIds: string[] = [];

    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('widget_a'), timeseriesWidget('widget_b'), timeseriesWidget('widget_c')],
      1000,
      2000,
      {
        onWidgetResult: (widgetResult) => {
          streamedWidgetIds.push(widgetResult.widget.id);
        },
      },
    );

    expect(result.aborted).toBe(false);
    expect(result.widgets).toHaveLength(3);
    expect(streamedWidgetIds.sort()).toEqual(['widget_a', 'widget_b', 'widget_c']);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('UNION ALL');
    expect(result.widgets[0]?.status).toBe('success');
    expect(result.widgets[0]?.status === 'success' && result.widgets[0].result.rows).toEqual([
      { time_key: 1000, metric_value: 1 },
    ]);
  });

  it('falls back to bounded-concurrency widget queries when the batch is rejected', async () => {
    let activeQueries = 0;
    let maxActiveQueries = 0;
    let calls = 0;
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        calls += 1;
        if (calls === 1) throw new Error('batch unsupported');
        activeQueries += 1;
        maxActiveQueries = Math.max(maxActiveQueries, activeQueries);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeQueries -= 1;
        return { rows: [{ time_key: 1000, metric_value: 1 }] as T[] };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({
      executor,
      maxConcurrentWidgets: 2,
    });
    const streamedWidgetIds: string[] = [];

    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('widget_a'), timeseriesWidget('widget_b'), timeseriesWidget('widget_c')],
      1000,
      2000,
      {
        onWidgetResult: (widgetResult) => {
          streamedWidgetIds.push(widgetResult.widget.id);
        },
      },
    );

    expect(result.aborted).toBe(false);
    expect(result.widgets).toHaveLength(3);
    expect(streamedWidgetIds.sort()).toEqual(['widget_a', 'widget_b', 'widget_c']);
    expect(maxActiveQueries).toBe(2);
  });

  it('does not enter the executor when the dashboard query is already aborted', async () => {
    let queryCount = 0;
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        queryCount += 1;
        return { rows: [{ metric_value: 1 }] as T[] };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });
    const controller = new AbortController();
    controller.abort();

    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('widget_a')],
      1000,
      2000,
      { signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
    expect(result.widgets).toHaveLength(0);
    expect(queryCount).toBe(0);
  });

  it('normalizes an abort from the multi-widget batch path to aborted', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });
    const controller = new AbortController();
    controller.abort();

    // Two widgets produce >=2 batch units, so the UNION batch path is taken.
    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('widget_a'), timeseriesWidget('widget_b')],
      1000,
      2000,
      { signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
    expect(result.widgets).toEqual([]);
  });

  it('replaces unbounded epoch range with actual summary extent and keeps hour grain', async () => {
    const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        calls.push({ sql: query.sql, params: query.params });
        if (query.sql.includes('min(started_at)')) {
          return {
            rows: [
              {
                min_ms: 1_788_345_041_887,
                max_ms: 1_793_538_252_274,
              },
            ],
          };
        }
        return { rows: [{ time_key: 1_788_345_041_887, metric_value: 1 }] };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });

    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('traffic-failures')],
      0,
      1_793_538_144_039,
    );

    expect(result.aborted).toBe(false);
    expect(result.widgets).toHaveLength(1);
    expect(result.widgets[0]!.status).toBe('success');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.sql).toContain('trace_summaries');
    expect(calls[0]!.sql).toContain('started_at');
    expect(calls[1]!.params[1]).toBe(1_788_345_041_887);
    expect(calls[1]!.params[2]).toBe(1_793_538_252_274);
    expect(calls[1]!.sql).toContain('3600000');
  });

  it('returns an empty successful timeseries result when unbounded scope has no telemetry rows', async () => {
    const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        calls.push({ sql: query.sql, params: query.params });
        return { rows: [] };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });

    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [timeseriesWidget('traffic-failures')],
      0,
      1_793_538_144_039,
    );

    expect(result.aborted).toBe(false);
    expect(result.widgets[0]!.status).toBe('success');
    expect(result.widgets[0]!.result.rows).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('resolves an unbounded span-time series against the span extent', async () => {
    const statements: string[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        statements.push(query.sql);
        return { rows: [] };
      },
    };
    const service = new DuckDBTelemetryDashboardQueryService({ executor });
    const widget = timeseriesWidget('hourly');
    widget.query.timeBasis = 'span_start';
    const result = await service.executeWidgetsWithPriorRange(
      TEST_PROJECT_ID,
      [widget],
      0,
      1_793_538_144_039,
    );
    expect(statements).toEqual([expect.stringContaining('min(start_ms) AS min_ms')]);
    expect(result.widgets[0]).toMatchObject({ status: 'success', result: { rows: [] } });
  });
});

function timeseriesWidget(id: string): DashboardQueryWidgetDefinition {
  return {
    id,
    title: id,
    query: {
      view: 'spans',
      shape: 'timeseries',
      metric: 'error_count',
      timeBucket: 'hour',
    },
  };
}
