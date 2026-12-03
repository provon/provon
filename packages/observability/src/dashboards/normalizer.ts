import { filterOperators, searchWidgetModes } from './definition.js';
import type {
  DashboardDefinition,
  DashboardViewId,
  FilterColumnDefinition,
  FilterOperator,
  FilterValueType,
  MetricFilter,
  QueryDefinition,
  SortDirection,
  TimeBucket,
  ViewDeclaration,
  WidgetLayoutDefinition,
  WidgetDefinition,
  WidgetQueryShape,
  WidgetSeriesLayout,
  WidgetSortDefinition,
  WidgetPresentationDefinition,
  WidgetDisplay,
} from './definition.js';
import {
  maxDashboardWidgets,
  sortDirections,
  timeBuckets,
  widgetQueryShapes,
  widgetSeriesLayouts,
  widgetDisplays,
} from './constants.js';
import { dashboardWidgetColumnSpans, dashboardWidgetRowSpans } from './layout.js';
import { filterOperatorOptions, widgetQueryShapeByDisplay } from './options.js';
import { DASHBOARD_VIEW_DECLARATIONS, DASHBOARD_VIEW_IDS } from './registry.js';

const ALLOWED_VIEWS = new Set<DashboardViewId>(DASHBOARD_VIEW_IDS);
const ALLOWED_QUERY_SHAPES = new Set<WidgetQueryShape>(widgetQueryShapes);
const ALLOWED_DISPLAYS = new Set<WidgetDisplay>(widgetDisplays);
const ALLOWED_SERIES_LAYOUTS = new Set<WidgetSeriesLayout>(widgetSeriesLayouts);
const ALLOWED_TIME_BUCKETS = new Set<TimeBucket>(timeBuckets);
const ALLOWED_FILTER_OPERATORS = new Set<FilterOperator>(filterOperators);
const ALLOWED_SORT_DIRECTIONS = new Set<SortDirection>(sortDirections);
const ALLOWED_SORT_FIELDS = new Set<WidgetSortDefinition['field']>([
  'metric_value',
  'dimension',
  'time',
]);
const ALLOWED_WIDGET_COLUMN_SPANS = new Set<number>(dashboardWidgetColumnSpans);
const ALLOWED_WIDGET_ROW_SPANS = new Set<number>(dashboardWidgetRowSpans);
const MAX_WIDGET_FILTERS = 20;
const MAX_WIDGET_DIMENSIONS = 2;
const MAX_WIDGET_LIMIT = 1000;
const MAX_DONUT_MEDIUM_LIMIT = 6;

export function normalizeDashboardDefinition(input: unknown): DashboardDefinition {
  if (!isRecord(input) || !Array.isArray(input.widgets)) {
    throw new Error('Dashboard definition must include a widgets array');
  }
  if (input.widgets.length > maxDashboardWidgets) {
    throw new Error(`Dashboard cannot contain more than ${maxDashboardWidgets} widgets`);
  }

  const seenIds = new Set<string>();
  const widgets = input.widgets.map((widget, index) => normalizeWidget(widget, index));
  for (const widget of widgets) {
    if (seenIds.has(widget.id)) throw new Error(`Duplicate widget id: ${widget.id}`);
    seenIds.add(widget.id);
  }
  return { widgets };
}

function normalizeWidget(input: unknown, index: number): WidgetDefinition {
  if (!isRecord(input)) throw new Error(`Widget ${index + 1} must be an object`);

  assertAllowedKeys(input, ['id', 'title', 'layout', 'kind', 'config'], `Widget ${index + 1}`);
  const id = normalizeNonEmptyString(input.id, `Widget ${index + 1} id`);
  const title = normalizeNonEmptyString(input.title, `Widget ${index + 1} title`);
  const layout = normalizeWidgetLayoutDefinition(input.layout, title);
  if (!isRecord(input.config)) throw new Error(`Widget ${title} config must be an object`);
  const config = input.config;
  if (input.kind === 'system-topology') {
    assertAllowedKeys(config, [], `Widget ${title} topology config`);
    return { kind: 'system-topology', id, title, layout, config: {} };
  }
  if (input.kind === 'search') {
    assertAllowedKeys(config, ['defaultMode'], `Widget ${title} search config`);
    return {
      kind: 'search',
      id,
      title,
      layout,
      config: {
        defaultMode: normalizeAllowedValue(
          config.defaultMode,
          new Set(searchWidgetModes),
          `Widget ${title} search mode`,
        ),
      },
    };
  }
  if (input.kind !== 'query') throw new Error(`Widget ${title} kind is invalid`);
  assertAllowedKeys(config, ['query', 'presentation'], `Widget ${title} query config`);
  const query = normalizeQueryDefinition(config.query, title);
  const presentation = normalizeWidgetPresentationDefinition(config.presentation, title);
  validateWidgetCompatibility(title, query, presentation);

  return { kind: 'query', id, title, layout, config: { query, presentation } };
}

function assertAllowedKeys(
  input: Record<string, unknown>,
  keys: readonly string[],
  label: string,
): void {
  const unexpected = Object.keys(input).find((key) => !keys.includes(key));
  if (unexpected) throw new Error(`${label} does not accept ${unexpected}`);
}

function normalizeWidgetLayoutDefinition(
  input: unknown,
  widgetTitle: string,
): WidgetLayoutDefinition {
  if (!isRecord(input)) throw new Error(`Widget ${widgetTitle} layout must be an object`);

  const columnSpan = Number(input.columnSpan);
  if (!ALLOWED_WIDGET_COLUMN_SPANS.has(columnSpan)) {
    throw new Error(`Widget ${widgetTitle} layout column span is invalid`);
  }
  const rowSpan = Number(input.rowSpan);
  if (!ALLOWED_WIDGET_ROW_SPANS.has(rowSpan)) {
    throw new Error(`Widget ${widgetTitle} layout row span is invalid`);
  }

  return {
    columnSpan: columnSpan as WidgetLayoutDefinition['columnSpan'],
    rowSpan: rowSpan as WidgetLayoutDefinition['rowSpan'],
  };
}

function normalizeWidgetPresentationDefinition(
  input: unknown,
  widgetTitle: string,
): WidgetPresentationDefinition {
  if (!isRecord(input)) throw new Error(`Widget ${widgetTitle} presentation must be an object`);

  assertAllowedKeys(
    input,
    ['display', 'icon', 'seriesLayout', 'goal'],
    `Widget ${widgetTitle} presentation`,
  );
  const display = normalizeAllowedValue(
    input.display,
    ALLOWED_DISPLAYS,
    `Widget ${widgetTitle} display`,
  );
  const presentation: WidgetPresentationDefinition = { display };
  if (input.icon !== undefined && input.icon !== null) {
    if (!isRecord(input.icon)) throw new Error(`Widget ${widgetTitle} icon must be an object`);
    presentation.icon = {
      url: normalizeWidgetIconUrl(input.icon.url, widgetTitle),
    };
  }
  if (input.seriesLayout !== undefined && input.seriesLayout !== null) {
    presentation.seriesLayout = normalizeAllowedValue(
      input.seriesLayout,
      ALLOWED_SERIES_LAYOUTS,
      `Widget ${widgetTitle} series layout`,
    );
  }
  if (input.goal !== undefined && input.goal !== null) {
    if (!isRecord(input.goal)) throw new Error(`Widget ${widgetTitle} goal must be an object`);
    const target = Number(input.goal.target);
    if (!Number.isFinite(target) || target <= 0) {
      throw new Error(`Widget ${widgetTitle} goal target must be a positive number`);
    }
    presentation.goal = { target };
    if (input.goal.label !== undefined && input.goal.label !== null) {
      presentation.goal.label = normalizeNonEmptyString(
        input.goal.label,
        `Widget ${widgetTitle} goal label`,
      );
    }
  }

  return presentation;
}

function normalizeWidgetIconUrl(value: unknown, widgetTitle: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Widget ${widgetTitle} icon URL is required`);
  }
  const url = value.trim();
  if (url.length > 2048) throw new Error(`Widget ${widgetTitle} icon URL is too long`);
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    // Fall through to a single consistent validation error below.
  }
  throw new Error(`Widget ${widgetTitle} icon URL must be an HTTP(S) or root-relative URL`);
}

function normalizeQueryDefinition(input: unknown, widgetTitle: string): QueryDefinition {
  if (!isRecord(input)) throw new Error(`Widget ${widgetTitle} query must be an object`);

  const view = normalizeAllowedValue(input.view, ALLOWED_VIEWS, `Widget ${widgetTitle} view`);
  const declaration = DASHBOARD_VIEW_DECLARATIONS[view];
  const metric = normalizeAllowedValue(
    input.metric,
    new Set(Object.keys(declaration.metrics)),
    `Widget ${widgetTitle} metric`,
  );
  const shape = normalizeAllowedValue(
    input.shape,
    ALLOWED_QUERY_SHAPES,
    `Widget ${widgetTitle} query shape`,
  );

  const query: QueryDefinition = { view, shape, metric };

  if (input.dimensions !== undefined && input.dimensions !== null) {
    if (!Array.isArray(input.dimensions)) {
      throw new Error(`Widget ${widgetTitle} dimensions must be an array`);
    }
    if (input.dimensions.length > MAX_WIDGET_DIMENSIONS) {
      throw new Error(
        `Widget ${widgetTitle} cannot contain more than ${MAX_WIDGET_DIMENSIONS} dimensions`,
      );
    }
    query.dimensions = input.dimensions.map((dimension, index) =>
      normalizeAllowedValue(
        dimension,
        new Set(Object.keys(declaration.dimensions)),
        `Widget ${widgetTitle} dimension ${index + 1}`,
      ),
    );
  }

  if (input.timeBucket !== undefined && input.timeBucket !== null) {
    query.timeBucket = normalizeAllowedValue(
      input.timeBucket,
      ALLOWED_TIME_BUCKETS,
      `Widget ${widgetTitle} timeBucket`,
    );
  }

  if (input.filters !== undefined && input.filters !== null) {
    if (!Array.isArray(input.filters))
      throw new Error(`Widget ${widgetTitle} filters must be an array`);
    if (input.filters.length > MAX_WIDGET_FILTERS) {
      throw new Error(
        `Widget ${widgetTitle} cannot contain more than ${MAX_WIDGET_FILTERS} filters`,
      );
    }
    query.filters = input.filters.map((filter, filterIndex) =>
      normalizeMetricFilter(filter, declaration, widgetTitle, filterIndex),
    );
  }

  if (input.limit !== undefined && input.limit !== null) {
    const limit = Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`Widget ${widgetTitle} limit must be a positive integer`);
    }
    query.limit = Math.min(limit, MAX_WIDGET_LIMIT);
  }

  if (input.sort !== undefined && input.sort !== null) {
    if (!isRecord(input.sort)) throw new Error(`Widget ${widgetTitle} sort must be an object`);
    query.sort = {
      field: normalizeAllowedValue(
        input.sort.field,
        ALLOWED_SORT_FIELDS,
        `Widget ${widgetTitle} sort field`,
      ),
      direction: normalizeAllowedValue(
        input.sort.direction,
        ALLOWED_SORT_DIRECTIONS,
        `Widget ${widgetTitle} sort direction`,
      ),
    };
  }

  return query;
}

function validateWidgetCompatibility(
  widgetTitle: string,
  query: QueryDefinition,
  presentation: WidgetPresentationDefinition,
): void {
  const expectedShape = widgetQueryShapeByDisplay[presentation.display];
  if (query.shape !== expectedShape) {
    throw new Error(
      `Widget ${widgetTitle} display ${presentation.display} requires ${expectedShape} query data`,
    );
  }

  const dimensions = query.dimensions ?? [];
  if (query.shape === 'single' && dimensions.length > 0) {
    throw new Error(`Widget ${widgetTitle} single-value queries cannot include dimensions`);
  }
  if (query.shape === 'timeseries') {
    query.timeBucket ??= 'day';
  } else if (query.timeBucket !== undefined) {
    throw new Error(`Widget ${widgetTitle} time buckets require a timeseries query`);
  }
  if (query.shape === 'breakdown' && dimensions.length === 0) {
    throw new Error(`Widget ${widgetTitle} breakdown queries require a dimension`);
  }

  const declaration = DASHBOARD_VIEW_DECLARATIONS[query.view];
  const metric = declaration.metrics[query.metric]!;
  const additivePresentation =
    presentation.display === 'area' ||
    presentation.display === 'summary' ||
    presentation.display === 'donut' ||
    presentation.seriesLayout === 'stacked' ||
    presentation.seriesLayout === 'normalized';
  if (additivePresentation && metric.aggregationKind !== 'additive') {
    throw new Error(
      `Widget ${widgetTitle} display ${presentation.display} requires an additive metric`,
    );
  }

  if (presentation.display === 'donut') {
    if (dimensions.length !== 1) {
      throw new Error(`Widget ${widgetTitle} donut charts require exactly one dimension`);
    }
    const dimension = declaration.dimensions[dimensions[0]!]!;
    if (dimension.cardinality === 'high') {
      throw new Error(
        `Widget ${widgetTitle} donut charts do not support high-cardinality dimensions`,
      );
    }
    if (
      dimension.cardinality === 'medium' &&
      (query.limit === undefined || query.limit > MAX_DONUT_MEDIUM_LIMIT)
    ) {
      throw new Error(
        `Widget ${widgetTitle} donut charts require an explicit limit of ${MAX_DONUT_MEDIUM_LIMIT} or fewer for medium-cardinality dimensions`,
      );
    }
  }

  if (presentation.goal !== undefined && presentation.display !== 'radial') {
    throw new Error(`Widget ${widgetTitle} goals are only supported by radial displays`);
  }
  if (presentation.display === 'radial' && !presentation.goal) {
    throw new Error(`Widget ${widgetTitle} radial charts require a goal target`);
  }
  if (
    presentation.seriesLayout !== undefined &&
    presentation.display !== 'area' &&
    presentation.display !== 'bar'
  ) {
    throw new Error(
      `Widget ${widgetTitle} series layouts are only supported by area and bar charts`,
    );
  }
  if (presentation.display === 'area' && presentation.seriesLayout === undefined) {
    presentation.seriesLayout = dimensions.length > 0 ? 'stacked' : 'overlap';
  }
  if (presentation.display === 'bar' && presentation.seriesLayout === undefined) {
    presentation.seriesLayout = dimensions.length > 0 ? 'stacked' : 'overlap';
  }
}

function normalizeMetricFilter(
  input: unknown,
  declaration: ViewDeclaration,
  widgetTitle: string,
  index: number,
): MetricFilter {
  if (!isRecord(input)) throw new Error(`Filter ${index + 1} in ${widgetTitle} must be an object`);
  const column = normalizeAllowedValue(
    input.column,
    new Set(Object.keys(declaration.filterColumns)),
    `Filter ${index + 1} column`,
  );
  const columnDefinition = declaration.filterColumns[column]!;
  const operator = normalizeAllowedValue(
    input.operator,
    ALLOWED_FILTER_OPERATORS,
    `Filter ${index + 1} operator`,
  );
  if (columnDefinition.operators && !columnDefinition.operators.includes(operator)) {
    throw new Error(`Filter ${index + 1} operator is invalid for ${columnDefinition.label}`);
  }
  const valueTypes = filterOperatorOptions.find((option) => option.value === operator)
    ?.valueTypes as FilterValueType[] | undefined;
  if (!valueTypes?.includes(columnDefinition.valueType)) {
    throw new Error(
      `Filter ${index + 1} operator is invalid for ${columnDefinition.valueType} values`,
    );
  }
  if (!isJsonPrimitive(input.value)) {
    throw new Error(`Filter ${index + 1} value must be a JSON primitive`);
  }
  return { column, operator, value: normalizeFilterValue(input.value, columnDefinition, index) };
}

function normalizeNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value.trim().slice(0, 200);
}

function normalizeAllowedValue<T extends string>(
  value: unknown,
  allowed: Set<T>,
  label: string,
): T {
  if (typeof value !== 'string' || !allowed.has(value as T)) throw new Error(`${label} is invalid`);
  return value as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isJsonPrimitive(value: unknown): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function normalizeFilterValue(
  value: string | number | boolean | null,
  column: FilterColumnDefinition,
  index: number,
): string | number | boolean | null {
  if (value === null) return null;
  if (column.valueType === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
    }
    throw new Error(`Filter ${index + 1} value must be true or false`);
  }
  if (column.valueType === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(numeric)) return numeric;
    throw new Error(`Filter ${index + 1} value must be a finite number`);
  }
  return String(value);
}
