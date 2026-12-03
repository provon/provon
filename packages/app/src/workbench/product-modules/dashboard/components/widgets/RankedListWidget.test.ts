import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import RankedListWidget from './RankedListWidget.svelte';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';

const widget: QueryWidgetDefinition = {
  id: 'w',
  title: 'Model spend',
  kind: 'query',
  layout: { columnSpan: 6, rowSpan: 2 },
  config: {
    query: {
      view: 'spans',
      shape: 'breakdown',
      metric: 'total_cost',
      dimensions: ['model'],
      limit: 8,
    },
    presentation: { display: 'list' },
  },
};

describe('RankedListWidget', () => {
  it('renders any breakdown, including zero values, without an implicit five-row cap', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      group_key: `model-${i}`,
      metric_value: i,
    }));
    const html = render(RankedListWidget, { props: { widget, rows } }).body;
    expect(html).toContain('model-7');
    expect(html).toContain('$0.00');
    expect(html.match(/data-list-row/g)).toHaveLength(8);
    expect(html).not.toContain('Unsupported');
  });
  it('renders noninteractive rows when no drilldown exists', () => {
    const html = render(RankedListWidget, {
      props: { widget, rows: [{ group_key: 'a', metric_value: 1 }] },
    }).body;
    expect(html).not.toContain('<button');
    expect(html).not.toContain('tabindex');
  });
  it('shows finding severity and impact in the initial view, not only hover', () => {
    const w = {
      ...widget,
      config: {
        ...widget.config,
        query: {
          view: 'findings' as const,
          shape: 'breakdown' as const,
          metric: 'open_findings',
          dimensions: ['finding'],
        },
      },
    };
    const html = render(RankedListWidget, {
      props: {
        widget: w,
        rows: [
          {
            finding: 'f',
            title: 'Timeout',
            severity: 'critical',
            category_label: 'Repetition / No Progress',
            metric_value: 4,
          },
        ],
        onDrillDown: () => {},
      },
    }).body;
    expect(html).toContain('Critical');
    expect(html).toContain('4 sessions');
    expect(html).not.toContain('Repetition');
    expect(html).not.toContain('View all');
  });
});
