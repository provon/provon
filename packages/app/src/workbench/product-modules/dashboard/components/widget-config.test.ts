import { describe, expect, it } from 'vitest';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import {
  serializeWidgetQueries,
  additionalMetricOptions,
  compatibleDisplayOptions,
  setWidgetDisplay,
  setWidgetDimension,
  setWidgetMetric,
  formatValue,
  formatUsd,
} from './widget-config';

function widget(): QueryWidgetDefinition {
  return {
    id: 'w',
    title: 'Cost by model',
    kind: 'query',
    layout: { columnSpan: 6, rowSpan: 2 },
    config: {
      query: {
        view: 'spans',
        shape: 'breakdown',
        metric: 'total_cost',
        dimensions: ['model'],
        filters: [{ column: 'environment', operator: 'eq', value: 'production' }],
        limit: 20,
        sort: { field: 'dimension', direction: 'asc' },
      },
      presentation: { display: 'horizontal_bar' },
    },
  };
}

describe('widget-config', () => {
  it('keeps presentation edits out of the query signature', () => {
    const w = widget();
    const before = serializeWidgetQueries([w]);
    setWidgetDisplay(w, 'table');
    w.config.presentation.icon = { url: '/icons/requests.svg' };
    w.title = 'Requests';
    w.layout = { columnSpan: 12, rowSpan: 3 };
    expect(serializeWidgetQueries([w])).toBe(before);
    expect(normalizeDashboardDefinition({ widgets: [w] }).widgets).toEqual([w]);
  });

  it('cleans display-specific settings while preserving the icon', () => {
    const w = widget();
    w.config.presentation.icon = { url: '/icons/requests.svg' };
    setWidgetDisplay(w, 'radial');
    expect(w.config.presentation.goal?.target).toBeGreaterThan(0);
    expect(normalizeDashboardDefinition({ widgets: [w] }).widgets).toEqual([w]);
    setWidgetDisplay(w, 'bar');
    expect(w.config.presentation).not.toHaveProperty('goal');
    expect(w.config.presentation.seriesLayout).toBe('overlap');
    setWidgetDisplay(w, 'line');
    expect(w.config.presentation).not.toHaveProperty('seriesLayout');
    expect(w.config.presentation.icon).toEqual({ url: '/icons/requests.svg' });
    expect(normalizeDashboardDefinition({ widgets: [w] }).widgets).toEqual([w]);
  });

  it('configures a distribution while preserving the chosen metric and filters', () => {
    const chart = widget();
    const filters = chart.config.query.filters;
    const displays = compatibleDisplayOptions(chart).map((option) => option.label);
    expect(displays).toContain('Distribution & Trend');
    expect(displays).not.toContain('Spend by agent');
    expect(displays).not.toContain('Token usage');
    setWidgetDisplay(chart, 'distribution_trend');
    setWidgetDimension(chart, 'service');
    expect(chart.config.query).toMatchObject({
      metric: 'total_cost',
      dimensions: ['service'],
      limit: 5,
    });
    expect(chart.config.query.filters).toEqual(filters);
    expect(normalizeDashboardDefinition({ widgets: [chart] }).widgets[0]?.config.query).toEqual(
      chart.config.query,
    );
    setWidgetDisplay(chart, 'table');
    expect(normalizeDashboardDefinition({ widgets: [chart] }).widgets[0]?.config.query.shape).toBe(
      'breakdown',
    );
  });
  it('lets a bar chart combine compatible metrics and clears them when grouping', () => {
    const chart = widget();
    setWidgetDisplay(chart, 'bar');
    setWidgetDimension(chart, 'none');
    setWidgetMetric(chart, 'model_input_tokens');
    expect(additionalMetricOptions(chart).map((option) => option.value)).toContain(
      'model_output_tokens',
    );
    chart.config.query.additionalMetrics = ['model_output_tokens'];
    chart.config.presentation.seriesLayout = 'stacked';
    expect(normalizeDashboardDefinition({ widgets: [chart] }).widgets).toEqual([chart]);
    setWidgetDimension(chart, 'service');
    expect(chart.config.query.additionalMetrics).toBeUndefined();
  });
  it.each(['list', 'summary'] as const)(
    'switches to %s without changing business query',
    (kind) => {
      const w = widget();
      const before = structuredClone(w.config.query);
      setWidgetDisplay(w, kind);
      expect(w.config.presentation.display).toBe(kind);
      expect(w.config.query).toEqual(before);
    },
  );
  it('offers lists for every metric but totals only for additive metrics', () => {
    const w = widget();
    expect(compatibleDisplayOptions(w).map((o) => o.value)).toContain('summary');
    w.config.query.metric = 'p95_latency';
    const kinds = compatibleDisplayOptions(w).map((o) => o.value);
    expect(kinds).toContain('list');
    expect(kinds).not.toContain('summary');
    expect(kinds).not.toContain('donut');
  });
  it('moves a summary to a breakdown when a metric cannot be summed', () => {
    const w = widget();
    setWidgetDisplay(w, 'summary');
    setWidgetMetric(w, 'p95_latency');
    expect(w.config.presentation.display).toBe('horizontal_bar');
    expect(w.config.query.dimensions).toEqual(['model']);
  });
});

describe('formatUsd / formatValue currency precision', () => {
  it('keeps zero and normal amounts on standard cents', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(5)).toBe('$5.00');
    expect(formatUsd(1234.5)).toBe('$1,235');
    expect(formatValue(0, 'total_cost')).toBe('$0.00');
  });

  it('reveals sub-cent spend instead of rounding non-zero cost to $0.00', () => {
    expect(formatUsd(0.0002)).toBe('$0.0002');
    expect(formatValue(0.0001107, 'total_cost')).toBe('$0.0001');
    expect(formatUsd(0.0000123)).toBe('$0.000012');
  });
});
