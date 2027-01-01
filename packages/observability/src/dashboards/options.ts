import type {
  FilterOperator,
  FilterValueType,
  TimeBucket,
  WidgetQueryShape,
  WidgetSortDefinition,
  WidgetDisplay,
} from './definition.js';

export const widgetDisplayOptions = [
  { value: 'metric', label: 'KPI Card', shape: 'single' },
  { value: 'line', label: 'Line Chart', shape: 'timeseries' },
  { value: 'area', label: 'Area Chart', shape: 'timeseries' },
  { value: 'bar', label: 'Bar Chart', shape: 'timeseries' },
  { value: 'horizontal_bar', label: 'Horizontal Bar', shape: 'breakdown' },
  { value: 'donut', label: 'Donut Chart', shape: 'breakdown' },
  { value: 'radial', label: 'Radial Goal', shape: 'single' },
  { value: 'table', label: 'Table Breakdown', shape: 'breakdown' },
  { value: 'summary', label: 'Breakdown Summary', shape: 'breakdown' },
  { value: 'list', label: 'Ranked List', shape: 'breakdown' },
  { value: 'distribution_trend', label: 'Distribution & Trend', shape: 'timeseries' },
] satisfies Array<{
  value: WidgetDisplay;
  label: string;
  shape: WidgetQueryShape;
}>;

export const widgetQueryShapeByDisplay = Object.fromEntries(
  widgetDisplayOptions.map((option) => [option.value, option.shape]),
) as Record<WidgetDisplay, WidgetQueryShape>;

export const timeBucketOptions = [
  { value: 'hour', label: 'Hourly', durationMs: 3600000 },
  { value: 'day', label: 'Daily', durationMs: 86400000 },
  { value: 'week', label: 'Weekly', durationMs: 604800000 },
  { value: 'month', label: 'Monthly', durationMs: 2592000000 },
] satisfies Array<{ value: TimeBucket; label: string; durationMs: number }>;

export const DASHBOARD_BUCKET_MS: Record<TimeBucket, number> = Object.fromEntries(
  timeBucketOptions.map((option) => [option.value, option.durationMs]),
) as Record<TimeBucket, number>;

export const filterOperatorOptions = [
  { value: 'eq', label: '=', valueTypes: ['string', 'number', 'boolean'] },
  { value: 'neq', label: '!=', valueTypes: ['string', 'number', 'boolean'] },
  { value: 'gt', label: '>', valueTypes: ['number'] },
  { value: 'gte', label: '>=', valueTypes: ['number'] },
  { value: 'lt', label: '<', valueTypes: ['number'] },
  { value: 'lte', label: '<=', valueTypes: ['number'] },
  { value: 'contains', label: 'Contains', valueTypes: ['string'] },
] satisfies Array<{ value: FilterOperator; label: string; valueTypes: FilterValueType[] }>;

export const widgetSortOptions = [
  { value: 'metric_value', label: 'Metric value' },
  { value: 'dimension', label: 'Dimension label' },
  { value: 'time', label: 'Time' },
] satisfies Array<{ value: WidgetSortDefinition['field']; label: string }>;
