export const widgetQueryShapes = ['single', 'timeseries', 'breakdown'] as const;

export const widgetDisplays = [
  'metric',
  'line',
  'area',
  'bar',
  'horizontal_bar',
  'donut',
  'radial',
  'table',
  'summary',
  'list',
] as const;

export const widgetSeriesLayouts = ['overlap', 'stacked', 'normalized'] as const;
export const timeBuckets = ['hour', 'day', 'week', 'month'] as const;
export const sortDirections = ['asc', 'desc'] as const;

export const maxDashboardWidgets = 24;
