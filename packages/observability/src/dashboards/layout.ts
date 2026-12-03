import type { WidgetLayoutDefinition, WidgetDisplay } from './definition.js';

export const dashboardWidgetColumnSpans = [2, 3, 4, 5, 6, 8, 12] as const;
export const dashboardWidgetRowSpans = [1, 2, 3] as const;

export function defaultDashboardWidgetLayout(display: WidgetDisplay): WidgetLayoutDefinition {
  if (display === 'metric' || display === 'summary') {
    return { columnSpan: 3, rowSpan: 1 };
  }
  if (display === 'donut' || display === 'radial') {
    return { columnSpan: 4, rowSpan: 2 };
  }
  return { columnSpan: 6, rowSpan: 2 };
}
