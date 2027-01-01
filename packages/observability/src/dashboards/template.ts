import type { WidgetDefinition } from './definition.js';
export const DEFAULT_DASHBOARD_WIDGETS: WidgetDefinition[] = [
  {
    kind: 'query',
    id: 'agent-spend',
    title: 'Spend by agent',
    layout: { columnSpan: 12, rowSpan: 2 },
    config: {
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'total_cost',
        dimensions: ['service'],
        limit: 5,
        timeBasis: 'span_start',
        autoTimeBucket: true,
      },
      presentation: {
        display: 'distribution_trend',
        timeZone: 'UTC',
        distribution: {
          shareTitle: 'Spend share (USD)',
          trendTitle: 'Spend trend (USD)',
          totalLabel: 'Total spend',
          remainderLabel: 'Other agents',
        },
      },
    },
  },
  {
    kind: 'query',
    id: 'hourly-usage',
    title: 'Token usage',
    layout: { columnSpan: 12, rowSpan: 2 },
    config: {
      query: {
        view: 'spans',
        shape: 'timeseries',
        metric: 'model_input_tokens',
        additionalMetrics: ['model_output_tokens'],
        timeBasis: 'span_start',
        autoTimeBucket: true,
      },
      presentation: { display: 'bar', seriesLayout: 'stacked', timeZone: 'UTC' },
    },
  },
];

export const DEFAULT_DASHBOARD = {
  widgets: DEFAULT_DASHBOARD_WIDGETS,
};

/**
 * Presentation of the seeded dashboard. Product policy — what a new project's
 * first dashboard is called and how it is described — lives beside the widget
 * template that defines its content.
 */
export const DEFAULT_PROJECT_DASHBOARD_NAME = 'Overview';
export const DEFAULT_PROJECT_DASHBOARD_DESCRIPTION = 'Agent spend and usage for this project.';
