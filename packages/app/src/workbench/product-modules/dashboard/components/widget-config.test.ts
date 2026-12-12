import { describe, expect, it } from 'vitest';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import { DEFAULT_SEARCH_WIDGET } from '@provon/observability/dashboards/template';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import {
  cloneWidget,
  serializeWidgetQueries,
  compatibleDisplayOptions,
  setWidgetDisplay,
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

  it('does not reload query data when a search widget is added or configured', () => {
    const chart = widget();
    const search = cloneWidget(DEFAULT_SEARCH_WIDGET);
    expect(serializeWidgetQueries([search, chart])).toBe(serializeWidgetQueries([chart]));
    search.title = 'Find trace';
    search.config.defaultMode = 'user-id';
    expect(serializeWidgetQueries([chart, search])).toBe(serializeWidgetQueries([chart]));
    expect(serializeWidgetQueries([search])).toBe('[]');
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
  it('preserves a findings severity query when switching to a list', () => {
    const w = widget();
    w.config.query = {
      view: 'findings',
      shape: 'breakdown',
      metric: 'open_findings',
      dimensions: ['severity'],
      filters: [{ column: 'queue', operator: 'eq', value: 'resolved' }],
      limit: 8,
    };
    const before = structuredClone(w.config.query);
    setWidgetDisplay(w, 'list');
    expect(w.config.query).toEqual(before);
  });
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
