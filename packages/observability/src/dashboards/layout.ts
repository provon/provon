import type { WidgetLayoutDefinition, WidgetDisplay } from './definition.js';

export const dashboardWidgetColumnSpans = [2, 3, 4, 5, 6, 8, 12] as const;
export const dashboardWidgetRowSpans = [1, 2, 3] as const;

export function defaultDashboardWidgetLayout(display: WidgetDisplay): WidgetLayoutDefinition {
  if (display === 'distribution_trend') return { columnSpan: 12, rowSpan: 2 };
  if (display === 'metric' || display === 'summary') {
    return { columnSpan: 3, rowSpan: 1 };
  }
  if (display === 'donut' || display === 'radial') {
    return { columnSpan: 4, rowSpan: 2 };
  }
  return { columnSpan: 6, rowSpan: 2 };
}

export function widgetColumnSpanOptions(
  display: WidgetDisplay,
): readonly WidgetLayoutDefinition['columnSpan'][] {
  if (display === 'distribution_trend') return [12];
  return dashboardWidgetColumnSpans;
}

export function widgetRowSpanOptions(
  display: WidgetDisplay,
): readonly WidgetLayoutDefinition['rowSpan'][] {
  return display === 'distribution_trend' ? [2, 3] : dashboardWidgetRowSpans;
}
