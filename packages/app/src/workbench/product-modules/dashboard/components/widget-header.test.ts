import { describe, expect, it } from 'vitest';
import { widgetHeaderPresentation } from './widget-header';
import type { WidgetDefinition } from '@provon/observability/dashboards/definition';

const widget: WidgetDefinition = {
  id: 'w',
  title: 'Summary',
  kind: 'query',
  layout: { columnSpan: 8, rowSpan: 2 },
  config: {
    query: {
      view: 'findings',
      shape: 'breakdown',
      metric: 'open_findings',
      dimensions: ['severity'],
      filters: [{ column: 'queue', operator: 'eq', value: 'active' }],
    },
    presentation: { display: 'summary' },
  },
};

describe('widgetHeaderPresentation', () => {
  it('keeps reading headers quiet for every display', () => {
    for (const display of ['summary', 'list', 'metric', 'area', 'table'] as const) {
      expect(
        widgetHeaderPresentation({
          ...widget,
          config: { ...widget.config, presentation: { display } },
        }),
      ).toEqual({
        showFilteredBadge: false,
        showQueryDescription: false,
      });
    }
  });
  it('exposes query details when configuring the widget', () => {
    expect(widgetHeaderPresentation(widget, true)).toEqual({
      showFilteredBadge: true,
      showQueryDescription: true,
    });
  });
});
