import { describe, expect, it, vi } from 'vitest';
import { widgetDrilldown } from './widget-navigation';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
vi.mock('$app/navigation', () => ({ replaceState: vi.fn(), pushState: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: false }));
const widget: QueryWidgetDefinition = {
  id: 'w',
  title: 'Failures',
  kind: 'query',
  layout: { columnSpan: 3, rowSpan: 1 },
  config: {
    query: {
      view: 'spans',
      shape: 'breakdown',
      metric: 'error_count',
      dimensions: ['status'],
    },
    presentation: { display: 'summary' },
  },
};
const input = { projectSlug: 'demo', range: '1d', pageFilters: [], widget };

describe('widget-navigation', () => {
  it('opens a trace list target for span widgets', () => {
    const target = widgetDrilldown(input);
    expect(target).toEqual({
      kind: 'trace-list',
      filters: expect.objectContaining({ facetState: { level: ['error'] }, dateRange: '24h' }),
    });
  });
});
