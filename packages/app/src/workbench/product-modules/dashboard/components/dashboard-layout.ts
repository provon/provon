import type {
  DashboardWidgetColumnSpan,
  DashboardWidgetRowSpan,
} from '@provon/observability/dashboards/definition';

export type DashboardMode = 'interactive' | 'fullscreen';

export function mediumDashboardWidgetColumnSpan(
  columnSpan: DashboardWidgetColumnSpan,
): DashboardWidgetColumnSpan {
  if (columnSpan === 2) return 4;
  if (columnSpan === 3) return 6;
  if (columnSpan === 4 || columnSpan === 5 || columnSpan === 8) return 12;
  return columnSpan;
}

const dashboardWidgetColumnSpanLabels: Record<DashboardWidgetColumnSpan, string> = {
  2: '1/6',
  3: '1/4',
  4: '1/3',
  5: '5/12',
  6: '1/2',
  8: '2/3',
  12: 'Full',
};

const dashboardWidgetRowSpanLabels: Record<DashboardWidgetRowSpan, string> = {
  1: 'Short',
  2: 'Medium',
  3: 'Tall',
};

export function formatDashboardWidgetColumnSpan(columnSpan: DashboardWidgetColumnSpan): string {
  return dashboardWidgetColumnSpanLabels[columnSpan];
}

export function formatDashboardWidgetRowSpan(rowSpan: DashboardWidgetRowSpan): string {
  return dashboardWidgetRowSpanLabels[rowSpan];
}

/** The same base row and gap are used by Grid: a two-row panel includes one gap. */
export function dashboardWidgetBlockSize(rowSpan: DashboardWidgetRowSpan): string {
  return `${rowSpan * 8 + (rowSpan - 1)}rem`;
}

export function dashboardTablePreviewLimit(mode: DashboardMode): number | null {
  return mode === 'interactive' ? 6 : null;
}
