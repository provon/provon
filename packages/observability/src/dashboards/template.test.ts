import { describe, expect, it } from 'vitest';
import { DEFAULT_DASHBOARD } from './template.js';
import { normalizeDashboardDefinition } from './normalizer.js';

describe('default dashboard template', () => {
  it('uses the two full-width spend and token widgets', () => {
    const { widgets } = normalizeDashboardDefinition(DEFAULT_DASHBOARD);
    expect(widgets.map((widget) => widget.kind)).toEqual(['query', 'query']);
    expect(widgets.map((widget) => widget.config.presentation.display)).toEqual([
      'distribution_trend',
      'bar',
    ]);
    expect(widgets.map((widget) => widget.layout)).toEqual([
      { columnSpan: 12, rowSpan: 2 },
      { columnSpan: 12, rowSpan: 2 },
    ]);
    expect(widgets[0]?.config.query).toMatchObject({
      metric: 'total_cost',
      dimensions: ['service'],
    });
    expect(widgets[1]?.config).toMatchObject({
      query: { metric: 'model_input_tokens', additionalMetrics: ['model_output_tokens'] },
      presentation: { seriesLayout: 'stacked' },
    });
  });
});
