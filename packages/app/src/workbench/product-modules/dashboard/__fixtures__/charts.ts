import type {
  QueryWidgetDefinition,
  WidgetDisplay,
} from '@provon/observability/dashboards/definition';
import { widgetQueryShapeByDisplay } from '@provon/observability/dashboards/options';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';

export const chartFixtureDisplays = [
  'radial',
  'line',
  'area',
  'bar',
  'horizontal_bar',
  'donut',
  'table',
  'summary',
  'list',
  'metric',
] as const;

export function chartFixtureWidget(display: WidgetDisplay): QueryWidgetDefinition {
  const shape = widgetQueryShapeByDisplay[display];
  const widget = {
    kind: 'query',
    id: display,
    title: `Sample ${display}`,
    layout: { columnSpan: 6, rowSpan: 2 },
    config: {
      query: {
        view: 'spans',
        shape,
        metric: 'total_traces',
        ...(shape === 'breakdown' || shape === 'timeseries' ? { dimensions: ['status'] } : {}),
        ...(shape === 'timeseries' ? { timeBucket: 'hour' } : {}),
      },
      presentation: {
        display,
        ...(display === 'radial' ? { goal: { target: 200, label: 'Requests' } } : {}),
        ...(display === 'area' || display === 'bar' ? { seriesLayout: 'stacked' } : {}),
      },
    },
  };
  const normalized = normalizeDashboardDefinition({ widgets: [widget] }).widgets[0]!;
  if (normalized.kind !== 'query') throw new Error('Expected query widget');
  return normalized;
}

const timeStart = Date.UTC(2026, 0, 1);
export function chartFixtureRows(widget: QueryWidgetDefinition): Record<string, unknown>[] {
  if (widget.config.query.shape === 'single') return [{ metric_value: 50 }];
  if (widget.config.query.shape === 'breakdown')
    return [
      { group_key: 'OK', metric_value: 40 },
      { group_key: 'ERROR', metric_value: 10 },
    ];
  return [40, 60, 50].flatMap((value, index) => [
    { time_key: timeStart + index * 3600000, group_key: 'OK', metric_value: value },
    { time_key: timeStart + index * 3600000, group_key: 'ERROR', metric_value: 10 + index * 5 },
  ]);
}
