import { describe, expect, it, vi } from 'vitest';
import { widgetDrilldownHref } from './widget-navigation';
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
    const href = widgetDrilldownHref({ ...input, row: { severity: 'high', metric_value: 1 } });
    expect(href).toContain('queue=resolved');
    expect(href).toContain('severity=high');
  });
  it('opens finding details regardless of the display', () => {
    const href = widgetDrilldownHref({
      ...input,
      widget: {
        ...widget,
        config: { ...widget.config, query: { ...widget.config.query, dimensions: ['finding'] } },
      },
      row: { finding: 'finding-a' },
    });
    expect(href).toContain('/findings/finding-a');
  });
  it('does not route a category breakdown to the first finding', () => {
    const href = widgetDrilldownHref({
      ...input,
      widget: {
        ...widget,
        config: { ...widget.config, query: { ...widget.config.query, dimensions: ['category'] } },
      },
      row: { category: 'latency' },
    });
    expect(href).toContain('category=latency');
  });
});
