import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import BreakdownSummaryWidget from './BreakdownSummaryWidget.svelte';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';

const widget: QueryWidgetDefinition = {
  id: 'w',
  title: 'Cost by model',
  kind: 'query',
  layout: { columnSpan: 3, rowSpan: 1 },
  config: {
    query: { view: 'spans', shape: 'breakdown', metric: 'total_cost', dimensions: ['model'] },
    presentation: { display: 'summary' },
  },
};

describe('BreakdownSummaryWidget', () => {
  it('renders a total and categories for arbitrary telemetry', () => {
    const html = render(BreakdownSummaryWidget, {
      props: {
        widget,
        rows: [
          { group_key: 'model-a', metric_value: 2 },
          { group_key: 'model-b', metric_value: 3 },
        ],
      },
    }).body;
    expect(html).toContain('$5.00');
    expect(html).toContain('model-a');
    expect(html).toContain('model-b');
    expect(html).not.toContain('Open');
  });

  it('renders zero instead of an empty state', () => {
    const html = render(BreakdownSummaryWidget, { props: { widget, rows: [] } }).body;
    expect(html).toContain('$0.00');
    expect(html).not.toContain('No matching data');
    expect(html).not.toContain('Enable checks');
  });
});
