import { describe, expect, it, vi } from 'vitest';
import { widgetDrilldown } from './widget-navigation';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
vi.mock('$app/navigation', () => ({ replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false }));
const widget: QueryWidgetDefinition = {
  id: 'w',
  title: 'Severity',
  kind: 'query',
  layout: { columnSpan: 3, rowSpan: 1 },
  config: {
    query: {
      view: 'findings',
      shape: 'breakdown',
      metric: 'open_findings',
      dimensions: ['severity'],
      filters: [{ column: 'queue', operator: 'eq', value: 'resolved' }],
    },
    presentation: { display: 'summary' },
  },
};
const input = { projectSlug: 'demo', range: '1d', pageFilters: [], widget };

describe('widget-navigation', () => {
  it('preserves a query queue instead of hardcoding active', () => {
    const target = widgetDrilldown({ ...input, row: { severity: 'high', metric_value: 1 } });
    expect(target.kind).toBe('href');
    if (target.kind !== 'href') return;
    expect(target.href).toContain('queue=resolved');
    expect(target.href).toContain('severity=high');
  });
  it('opens finding details regardless of the display', () => {
    const target = widgetDrilldown({
      ...input,
      widget: {
        ...widget,
        config: { ...widget.config, query: { ...widget.config.query, dimensions: ['finding'] } },
      },
      row: { finding: 'finding-a' },
    });
    expect(target.kind).toBe('href');
    if (target.kind !== 'href') return;
    expect(target.href).toContain('/findings/finding-a');
  });
  it('does not route a category breakdown to the first finding', () => {
    const target = widgetDrilldown({
      ...input,
      widget: {
        ...widget,
        config: { ...widget.config, query: { ...widget.config.query, dimensions: ['category'] } },
      },
      row: { category: 'latency' },
    });
    expect(target.kind).toBe('href');
    if (target.kind !== 'href') return;
    expect(target.href).toContain('category=latency');
  });
  it('opens a trace list target for span widgets', () => {
    const target = widgetDrilldown({
      ...input,
      widget: {
        ...widget,
        config: {
          ...widget.config,
          query: {
            ...widget.config.query,
            view: 'spans',
            metric: 'error_count',
          },
        },
      },
    });
    expect(target).toEqual({
      kind: 'trace-list',
      filters: expect.objectContaining({ facetState: { level: ['error'] }, dateRange: '24h' }),
    });
  });
});
