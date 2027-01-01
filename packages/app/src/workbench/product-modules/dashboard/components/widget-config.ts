import {
  filterOperatorOptions as sharedFilterOperatorOptions,
  timeBucketOptions as sharedTimeBucketOptions,
  widgetQueryShapeByDisplay,
  widgetSortOptions,
  widgetDisplayOptions,
} from '@provon/observability/dashboards/options';
import type {
  DashboardViewId,
  FilterValueType,
  MetricFilter,
  ViewDeclaration,
  QueryWidgetDefinition,
  WidgetDefinition,
  WidgetDisplay,
} from '@provon/observability/dashboards/definition';
import { DASHBOARD_VIEW_DECLARATIONS, SPANS_VIEW } from '@provon/observability/dashboards/registry';
import { maxDistributionGroups } from '@provon/observability/dashboards/constants';
import { defaultDashboardWidgetLayout } from '@provon/observability/dashboards/layout';

export const displayOptions = widgetDisplayOptions;
export const timeBucketOptions = sharedTimeBucketOptions;
export const filterOperatorOptions = sharedFilterOperatorOptions;
export const sortOptions = widgetSortOptions;

function viewDeclaration(view: DashboardViewId): ViewDeclaration {
  return DASHBOARD_VIEW_DECLARATIONS[view] ?? SPANS_VIEW;
}

/** Every metric the whole system knows, across all views (for cross-view lookups). */
const allMetricDefinitions = new Map<
  string,
  {
    id: string;
    label: string;
    valueFormat: string;
    improvementDirection: string;
    aggregationKind: string;
  }
>();
for (const declaration of Object.values(DASHBOARD_VIEW_DECLARATIONS)) {
  for (const metric of Object.values(declaration.metrics)) {
    allMetricDefinitions.set(metric.id, metric);
  }
}

/** Every dimension label across all views (for header/caption rendering). */
const allDimensionLabels = new Map<string, string>();
for (const declaration of Object.values(DASHBOARD_VIEW_DECLARATIONS)) {
  for (const dimension of Object.values(declaration.dimensions)) {
    allDimensionLabels.set(dimension.id, dimension.label);
  }
}

export interface WidgetMetricOption {
  value: string;
  label: string;
  format: string;
  aggregationKind: string;
}

export function metricOptionsForView(view: DashboardViewId): WidgetMetricOption[] {
  return Object.values(viewDeclaration(view).metrics).map((metric) => ({
    value: metric.id,
    label: metric.label,
    format: metric.valueFormat,
    aggregationKind: metric.aggregationKind,
  }));
}

/** Spans defaults, kept for page-level filters that are spans-oriented. */
export const metricOptions: WidgetMetricOption[] = metricOptionsForView('spans');

export interface WidgetDimensionOption {
  value: string;
  label: string;
  cardinality?: 'low' | 'medium' | 'high';
}

export function dimensionOptionsForView(view: DashboardViewId): WidgetDimensionOption[] {
  return [
    { value: 'none', label: 'No Grouping' },
    ...Object.values(viewDeclaration(view).dimensions).map((dimension) => ({
      value: dimension.id,
      label: dimension.label,
      cardinality: dimension.cardinality,
    })),
  ];
}

export const dimensionOptions: WidgetDimensionOption[] = dimensionOptionsForView('spans');

export interface WidgetFilterColumnOption {
  value: string;
  label: string;
  valueType: FilterValueType;
  operators?: readonly string[];
  suggestedValues: readonly string[];
}

export function filterColumnOptionsForView(view: DashboardViewId): WidgetFilterColumnOption[] {
  return Object.values(viewDeclaration(view).filterColumns).map((column) => ({
    value: column.id,
    label: column.label,
    valueType: column.valueType,
    operators: column.operators,
    suggestedValues: column.suggestedValues ?? [],
  }));
}

export const filterColumnOptions: WidgetFilterColumnOption[] = filterColumnOptionsForView('spans');

export function cloneWidget<T extends WidgetDefinition>(widget: T): T {
  return JSON.parse(JSON.stringify(widget)) as T;
}

export function serializeWidget(widget: WidgetDefinition): string {
  return JSON.stringify(widget);
}

export function serializeWidgetQueries(widgets: WidgetDefinition[]): string {
  return JSON.stringify(
    widgets
      .map((widget) => ({
        id: widget.id,
        distribution: widget.config.presentation.display === 'distribution_trend' || undefined,
        query: cloneWidget(widget).config.query,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
}

export function haveSameWidgetDefinitions(a: WidgetDefinition[], b: WidgetDefinition[]): boolean {
  return (
    a.length === b.length &&
    a.every((widget, index) => serializeWidget(widget) === serializeWidget(b[index]!))
  );
}

export function haveSameWidgetOrder(a: WidgetDefinition[], b: WidgetDefinition[]): boolean {
  return a.length === b.length && a.every((widget, index) => widget.id === b[index]?.id);
}

/** Display compatibility depends on data shape and aggregation, never a business goal. */
export function compatibleDisplayOptions(widget: QueryWidgetDefinition) {
  return displayOptions.filter((option) => {
    const additive = metricAggregationKind(widget.config.query.metric) === 'additive';
    if (!additive && ['area', 'donut', 'summary', 'distribution_trend'].includes(option.value))
      return false;
    if (option.value === 'distribution_trend') {
      return dimensionOptionsForView(widget.config.query.view).some(
        (dimension) => dimension.cardinality === 'low' || dimension.cardinality === 'medium',
      );
    }
    return true;
  });
}

/**
 * Reset a widget to the canonical default for a view: its metric, dimensions,
 * filters, display and layout all move to that view's legal defaults.
 */
export function setWidgetView(widget: QueryWidgetDefinition, view: DashboardViewId): void {
  widget.config.query.view = view;
  widget.config.query.filters = [];
  widget.config.query.timeBucket = undefined;
  delete widget.config.query.autoTimeBucket;
  delete widget.config.query.timeBasis;
  delete widget.config.query.additionalMetrics;
  widget.config.query.sort = undefined;
  delete widget.config.presentation.goal;
  delete widget.config.presentation.seriesLayout;
  delete widget.config.presentation.distribution;
  delete widget.config.presentation.timeZone;

  widget.config.query.metric = 'total_traces';
  widget.config.query.shape = 'single';
  widget.config.query.dimensions = undefined;
  widget.config.query.limit = undefined;
  widget.config.presentation.display = 'metric';
  widget.layout = defaultDashboardWidgetLayout('metric');
}

export function setWidgetDisplay(widget: QueryWidgetDefinition, display: WidgetDisplay): void {
  const previousDisplay = widget.config.presentation.display;
  const shape = widgetQueryShapeByDisplay[display];
  widget.config.presentation.display = display;
  widget.config.query.shape = shape;

  if (shape === 'timeseries') {
    if (!widget.config.query.autoTimeBucket) widget.config.query.timeBucket ??= 'day';
  } else {
    delete widget.config.query.timeBucket;
    delete widget.config.query.timeBasis;
    delete widget.config.query.autoTimeBucket;
    delete widget.config.presentation.timeZone;
  }

  if (display !== 'radial') delete widget.config.presentation.goal;
  if (shape === 'single') {
    delete widget.config.query.dimensions;
  } else if (shape === 'breakdown' && !widget.config.query.dimensions?.length) {
    widget.config.query.dimensions = ['status'];
  }
  if (display === 'donut') {
    const currentDimension = widget.config.query.dimensions?.[0];
    const declaration = viewDeclaration(widget.config.query.view);
    widget.config.query.dimensions = [
      currentDimension && declaration.dimensions[currentDimension]?.cardinality === 'low'
        ? currentDimension
        : 'status',
    ];
  }

  if (display === 'distribution_trend') {
    const current = widget.config.query.dimensions?.[0];
    const dimensions = dimensionOptionsForView(widget.config.query.view).filter(
      (option) => option.cardinality === 'low' || option.cardinality === 'medium',
    );
    const dimension = dimensions.find((option) => option.value === current) ?? dimensions[0];
    widget.config.query.dimensions = dimension ? [dimension.value] : undefined;
    widget.config.query.limit = Math.min(
      widget.config.query.limit ?? maxDistributionGroups,
      maxDistributionGroups,
    );
    delete widget.config.query.sort;
    if (previousDisplay !== display) widget.layout = defaultDashboardWidgetLayout(display);
  } else if (previousDisplay === 'distribution_trend') {
    delete widget.config.presentation.distribution;
    delete widget.config.query.limit;
  }
  if (!supportsAdditionalMetrics(widget)) delete widget.config.query.additionalMetrics;

  if (display === 'area' || display === 'bar') {
    widget.config.presentation.seriesLayout =
      metricAggregationKind(widget.config.query.metric) === 'additive' &&
      (Boolean(widget.config.query.dimensions?.length) ||
        Boolean(widget.config.query.additionalMetrics?.length))
        ? 'stacked'
        : 'overlap';
  } else {
    delete widget.config.presentation.seriesLayout;
  }
  if (widget.config.query.additionalMetrics?.length) pruneAdditionalMetrics(widget);
  if (display === 'radial') {
    widget.config.presentation.goal ??= {
      target: metricValueFormat(widget.config.query.metric) === 'percent' ? 100 : 1,
      label: 'Goal',
    };
  }
}

export function setWidgetMetric(widget: QueryWidgetDefinition, metric: string): void {
  widget.config.query.metric = metric;
  if (metricAggregationKind(metric) !== 'additive') {
    if (
      widget.config.presentation.display === 'area' ||
      widget.config.presentation.display === 'distribution_trend'
    )
      setWidgetDisplay(widget, 'line');
    if (
      widget.config.presentation.display === 'donut' ||
      widget.config.presentation.display === 'summary'
    )
      setWidgetDisplay(widget, 'horizontal_bar');
    if (widget.config.presentation.seriesLayout !== undefined)
      widget.config.presentation.seriesLayout = 'overlap';
  }
  if (widget.config.presentation.display === 'radial' && metricValueFormat(metric) === 'percent') {
    widget.config.presentation.goal = {
      target: 100,
      label: widget.config.presentation.goal?.label ?? 'Goal',
    };
  }
  pruneAdditionalMetrics(widget);
}

export function supportsAdditionalMetrics(widget: QueryWidgetDefinition): boolean {
  return (
    ['line', 'area', 'bar'].includes(widget.config.presentation.display) &&
    !widget.config.query.dimensions?.length
  );
}

export function additionalMetricOptions(widget: QueryWidgetDefinition): WidgetMetricOption[] {
  const { query, presentation } = widget.config;
  const additive =
    presentation.display === 'area' ||
    presentation.seriesLayout === 'stacked' ||
    presentation.seriesLayout === 'normalized';
  return metricOptionsForView(query.view).filter(
    (option) =>
      option.value !== query.metric &&
      option.format === metricValueFormat(query.metric) &&
      (!additive || option.aggregationKind === 'additive'),
  );
}

export function pruneAdditionalMetrics(widget: QueryWidgetDefinition): void {
  const allowed = new Set(additionalMetricOptions(widget).map((option) => option.value));
  const metrics = widget.config.query.additionalMetrics?.filter((metric) => allowed.has(metric));
  if (metrics?.length) widget.config.query.additionalMetrics = metrics;
  else delete widget.config.query.additionalMetrics;
}

export function metricAggregationKind(metric: string): string {
  return allMetricDefinitions.get(metric)?.aggregationKind ?? 'additive';
}

export function metricIsAdditive(metric: string): boolean {
  return metricAggregationKind(metric) === 'additive';
}

export function widgetDimension(widget: QueryWidgetDefinition, index = 0): string | undefined {
  const dimension = widget.config.query.dimensions?.[index];
  return dimension && dimension !== 'none' ? dimension : undefined;
}

export function setWidgetDimension(
  widget: QueryWidgetDefinition,
  dimension: string,
  index = 0,
): void {
  const dimensions = [...(widget.config.query.dimensions ?? [])];
  if (index === 0 && (dimension === 'none' || !dimension)) {
    delete widget.config.query.dimensions;
    return;
  }
  if (index === 1 && (dimension === 'none' || !dimension)) {
    if (dimensions.length > 1) dimensions.length = 1;
    widget.config.query.dimensions = dimensions.length ? dimensions : undefined;
    return;
  }
  dimensions[index] = dimension;
  widget.config.query.dimensions = dimensions.filter(Boolean);
  delete widget.config.query.additionalMetrics;
}

export function widgetFilters(widget: QueryWidgetDefinition): MetricFilter[] {
  return widget.config.query.filters ?? [];
}

export function formatMetricLabel(metric: string): string {
  return allMetricDefinitions.get(metric)?.label ?? metric.replaceAll('_', ' ');
}

export function formatDimensionLabel(dimension?: string): string {
  if (!dimension) return '';
  return allDimensionLabels.get(dimension) ?? dimension.replaceAll('_', ' ');
}

function metricValueFormat(metric: string): string {
  return allMetricDefinitions.get(metric)?.valueFormat ?? 'number';
}

export function filterColumnValueType(
  column: string,
  view: DashboardViewId = 'spans',
): FilterValueType {
  return viewDeclaration(view).filterColumns[column]?.valueType ?? 'string';
}

export function filterColumnSuggestedValues(
  column: string,
  view: DashboardViewId = 'spans',
): string[] {
  return viewDeclaration(view).filterColumns[column]?.suggestedValues?.map(String) ?? [];
}

export function filterOperatorsForColumn(column: string, view: DashboardViewId = 'spans') {
  const columnDefinition = viewDeclaration(view).filterColumns[column];
  return filterOperatorOptions.filter((option) => {
    if (columnDefinition?.operators && !columnDefinition.operators.includes(option.value)) {
      return false;
    }
    const valueTypes = option.valueTypes as FilterValueType[];
    return valueTypes.includes(columnDefinition?.valueType ?? 'string');
  });
}

export function formatValue(value: unknown, metric: string): string {
  const numericValue = typeof value === 'number' ? value : Number(value ?? 0);
  if (Number.isNaN(numericValue)) return '—';
  const format = metricValueFormat(metric);
  if (format === 'percent') {
    return `${numericValue.toFixed(1)}%`;
  }
  if (format === 'currency_usd') {
    return formatUsd(numericValue);
  }
  if (format === 'duration_ms') {
    return new Intl.NumberFormat('en-US', {
      style: 'unit',
      unit: 'millisecond',
      unitDisplay: 'short',
      maximumFractionDigits: numericValue > 1000 ? 0 : 1,
    }).format(numericValue);
  }
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(numericValue);
}

/**
 * Format USD with enough precision to keep sub-cent usage meaningful. A typical
 * agent run costs a fraction of a cent, so a flat two-decimal format renders a
 * non-zero spend as "$0.00" and looks like cost attribution is broken.
 */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '$0.00';
  const abs = Math.abs(value);
  // Keep standard cents for normal amounts; reveal 4–6 decimals only for tiny
  // per-run costs. Large amounts round to whole dollars as before.
  let minimumFractionDigits: number;
  let maximumFractionDigits: number;
  if (abs >= 100) {
    minimumFractionDigits = 0;
    maximumFractionDigits = 0;
  } else if (abs >= 0.01) {
    minimumFractionDigits = 2;
    maximumFractionDigits = 2;
  } else if (abs >= 0.0001) {
    minimumFractionDigits = 0;
    maximumFractionDigits = 4;
  } else {
    minimumFractionDigits = 0;
    maximumFractionDigits = 6;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits,
    maximumFractionDigits,
  }).format(value);
}
