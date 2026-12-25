import type {
  QueryDefinition,
  WidgetLayoutDefinition,
  QueryWidgetDefinition,
  SearchWidgetDefinition,
  SystemTopologyWidgetDefinition,
  WidgetDefinition,
  WidgetSeriesLayout,
  WidgetDisplay,
} from './definition.js';
import { defaultDashboardWidgetLayout } from './layout.js';
import { widgetQueryShapeByDisplay } from './options.js';

function spanWidget(
  id: string,
  title: string,
  display: WidgetDisplay,
  metric: string,
  options: {
    view?: string;
    query?: Omit<QueryDefinition, 'view' | 'shape' | 'metric'>;
    layout?: WidgetLayoutDefinition;
    seriesLayout?: WidgetSeriesLayout;
  } = {},
): QueryWidgetDefinition {
  return {
    kind: 'query',
    id,
    title,
    layout: options.layout ?? defaultDashboardWidgetLayout(display),
    config: {
      query: {
        view: (options.view ?? 'spans') as QueryDefinition['view'],
        shape: widgetQueryShapeByDisplay[display],
        metric,
        ...options.query,
      },
      presentation: {
        display,
        seriesLayout: options.seriesLayout,
      },
    },
  };
}

/**
 * A regular editable dashboard: compact context, actionable objects, then trends.
 * Widget kinds describe behavior; query displays describe presentation.
 * Business meaning is entirely in each query.
 */
export const DEFAULT_SEARCH_WIDGET: SearchWidgetDefinition = {
  kind: 'search',
  id: 'search',
  title: 'Session search',
  layout: { columnSpan: 12, rowSpan: 1 },
  config: { defaultMode: 'auto' },
};

export const DEFAULT_SYSTEM_TOPOLOGY_WIDGET: SystemTopologyWidgetDefinition = {
  kind: 'system-topology',
  id: 'system-topology',
  title: 'System map',
  layout: { columnSpan: 12, rowSpan: 3 },
  config: {},
};

export const DEFAULT_DASHBOARD_WIDGETS: WidgetDefinition[] = [
  DEFAULT_SYSTEM_TOPOLOGY_WIDGET,
  spanWidget('open-findings', 'Open findings', 'summary', 'open_findings', {
    view: 'findings',
    query: {
      dimensions: ['severity'],
      filters: [{ column: 'queue', operator: 'eq', value: 'active' }],
    },
    layout: { columnSpan: 3, rowSpan: 1 },
  }),
  spanWidget('failed-sessions-kpi', 'Failed sessions', 'metric', 'failed_conversations', {
    layout: { columnSpan: 3, rowSpan: 1 },
  }),
  spanWidget('sessions', 'Sessions', 'metric', 'total_conversations', {
    layout: { columnSpan: 3, rowSpan: 1 },
  }),
  spanWidget('cost', 'Cost', 'metric', 'total_cost', {
    layout: { columnSpan: 3, rowSpan: 1 },
  }),
  spanWidget('failing-agents', 'Failures by subagent', 'horizontal_bar', 'failed_conversations', {
    query: { dimensions: ['agent'], limit: 5 },
    layout: { columnSpan: 6, rowSpan: 2 },
  }),
  spanWidget('tool-calls', 'Tool calls', 'donut', 'tool_span_count', {
    query: { dimensions: ['tool'], limit: 6 },
    layout: { columnSpan: 6, rowSpan: 2 },
  }),
  spanWidget('traffic-failures', 'Traffic & failures', 'area', 'total_traces', {
    query: { dimensions: ['status'], timeBucket: 'hour' },
    seriesLayout: 'stacked',
    layout: { columnSpan: 8, rowSpan: 2 },
  }),
  // Latency has a different axis and question from traffic volume; keep it
  // separate instead of reusing the trace-count chart.
  spanWidget('p95-latency', 'P95 latency', 'line', 'p95_latency', {
    query: { timeBucket: 'hour' },
    layout: { columnSpan: 4, rowSpan: 2 },
  }),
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
export const DEFAULT_PROJECT_DASHBOARD_DESCRIPTION =
  "Your project's system map, open findings, sessions, and spend at a glance.";
