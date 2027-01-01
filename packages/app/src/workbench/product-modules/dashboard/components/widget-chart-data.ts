import type { ChartConfig } from '$lib/components/ui/chart';
import type {
  QueryWidgetDefinition,
  WidgetSeriesLayout,
} from '@provon/observability/dashboards/definition';
import { formatMetricLabel } from './widget-config';

export interface DashboardChartSeries {
  key: string;
  label: string;
  value: string;
  color: string;
}

export interface DashboardTimePoint {
  time_key: number;
  [key: string]: number;
}

export interface DashboardBreakdownPoint {
  key: string;
  label: string;
  value: number;
  color: string;
  percent: number;
  source: Record<string, unknown>;
}

const chartColors = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
  'var(--color-muted-foreground)',
];

export function createTimeSeriesModel(
  widget: QueryWidgetDefinition,
  rows: Record<string, unknown>[],
): {
  points: DashboardTimePoint[];
  series: DashboardChartSeries[];
  config: ChartConfig;
} {
  const { metric, additionalMetrics } = widget.config.query;
  const multiMetric = Boolean(additionalMetrics?.length);
  const seriesId = (row: Record<string, unknown>) =>
    multiMetric ? String(row.metric_key) : String(row.group_key ?? widget.title);
  const ids = multiMetric ? [metric, ...additionalMetrics!] : [...new Set(rows.map(seriesId))];
  const series = ids.map((id, index): DashboardChartSeries => {
    const key = `series_${index}`;
    const label = multiMetric ? formatMetricLabel(id) : id;
    return {
      key,
      label,
      value: key,
      color: chartColor(label, index),
    };
  });
  const seriesById = new Map(ids.map((id, index) => [id, series[index]!]));
  const pointsByTime = new Map<number, DashboardTimePoint>();

  for (const row of rows) {
    const time = Number(row.time_key);
    if (!Number.isFinite(time)) continue;
    const item = seriesById.get(seriesId(row));
    if (!item) continue;
    const point = pointsByTime.get(time) ?? { time_key: time };
    point[item.key] = finiteNumber(row.metric_value);
    pointsByTime.set(time, point);
  }

  const points = [...pointsByTime.values()].sort((a, b) => a.time_key - b.time_key);
  for (const point of points) {
    for (const item of series) point[item.key] ??= 0;
  }

  return {
    points,
    series,
    config: Object.fromEntries(
      series.map((item) => [
        item.key,
        {
          label: item.label,
          color: item.color,
        },
      ]),
    ),
  };
}

export function timeSeriesValueDomain(
  points: DashboardTimePoint[],
  series: DashboardChartSeries[],
  layout: WidgetSeriesLayout = 'overlap',
): [number, number] {
  if (layout === 'normalized') return [0, 1];
  let minimum = 0;
  let maximum = 0;
  for (const point of points) {
    const values = series.map((item) => finiteNumber(point[item.key]));
    if (layout === 'stacked') {
      minimum = Math.min(
        minimum,
        values.reduce((sum, value) => sum + Math.min(0, value), 0),
      );
      maximum = Math.max(
        maximum,
        values.reduce((sum, value) => sum + Math.max(0, value), 0),
      );
    } else {
      minimum = Math.min(minimum, ...values);
      maximum = Math.max(maximum, ...values);
    }
  }
  return [minimum, maximum === minimum ? minimum + 1 : maximum];
}

export function createBreakdownModel(rows: Record<string, unknown>[]): {
  points: DashboardBreakdownPoint[];
  config: ChartConfig;
  total: number;
} {
  const sourcePoints = rows
    .map((row) => ({
      label:
        row.group_key === undefined || row.group_key === null ? 'Unknown' : String(row.group_key),
      value: Math.max(0, finiteNumber(row.metric_value)),
      source: row,
    }))
    .filter((point) => point.value > 0 || rows.length === 1);
  const total = sourcePoints.reduce((sum, point) => sum + point.value, 0);
  const points = sourcePoints.map(
    (point, index): DashboardBreakdownPoint => ({
      ...point,
      key: `category_${index}`,
      color: chartColor(point.label, index),
      percent: total > 0 ? (point.value / total) * 100 : 0,
    }),
  );

  return {
    points,
    total,
    config: Object.fromEntries(
      points.map((point) => [
        point.key,
        {
          label: point.label,
          color: point.color,
        },
      ]),
    ),
  };
}

function chartColor(label: string, index: number): string {
  const normalized = label.trim().toUpperCase();
  if (normalized === 'ERROR' || normalized === 'FAIL' || normalized === 'FAILED') {
    return 'var(--color-destructive)';
  }
  if (normalized === 'OK' || normalized === 'SUCCESS' || normalized === 'SUCCEEDED') {
    return 'var(--color-success)';
  }
  if (normalized === 'UNSET' || normalized === 'UNKNOWN') {
    return 'var(--color-muted-foreground)';
  }
  return chartColors[index % chartColors.length]!;
}

function finiteNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}
