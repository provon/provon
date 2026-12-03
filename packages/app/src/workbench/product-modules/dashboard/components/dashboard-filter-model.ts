import type { FacetState } from '$lib/components/data-views/types';
import type {
  MetricFilter,
  QueryWidgetDefinition,
  WidgetDefinition,
} from '@provon/observability/dashboards/definition';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import { writeTraceQueryState } from '$lib/observability/trace-query-state';
import { defaultTimeRange, normalizeTimeRangeValue } from '@provon/observability/time-range';
import {
  cloneWidget,
  filterColumnOptions,
  filterColumnValueType,
  filterOperatorsForColumn,
  widgetDimension,
} from './widget-config';

export type DashboardPageFilters = MetricFilter[];

const dashboardFiltersParam = 'df';

const fallbackFilterColumn = 'environment';

const dimensionToFilterColumn: Record<string, string> = {
  agent: 'agent_name',
  conversation: 'conversation_id',
  environment: 'environment',
  model: 'request_model',
  provider: 'provider_name',
  status: 'status',
  trace_name: 'name',
  user: 'user_id',
  workflow: 'workflow_name',
};

const metricFilterToTraceFacet: Record<string, string> = {
  agent_name: 'agent',
  conversation_id: 'conversationId',
  environment: 'environment',
  name: 'name',
  operation_name: 'name',
  provider_name: 'provider',
  request_model: 'model',
  response_model: 'model',
  span_type: 'type',
  status: 'level',
  user_id: 'userId',
  workflow_name: 'workflow',
};

const metricToTraceFilters: Record<string, MetricFilter[]> = {
  error_count: [{ column: 'status', operator: 'eq', value: 'ERROR' }],
  error_rate: [{ column: 'status', operator: 'eq', value: 'ERROR' }],
  llm_span_count: [{ column: 'span_type', operator: 'eq', value: 'llm' }],
  tool_span_count: [{ column: 'span_type', operator: 'eq', value: 'tool' }],
};

export function cloneDashboardPageFilters(
  filters: DashboardPageFilters = [],
): DashboardPageFilters {
  return filters.map((filter) => ({ ...filter }));
}

export function dashboardPageFiltersFromSearchParams(
  params: URLSearchParams,
): DashboardPageFilters {
  const raw = params.get(dashboardFiltersParam);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeDashboardPageFilters(parsed) : [];
  } catch {
    return [];
  }
}

export function writeDashboardPageFiltersToSearchParams(
  params: URLSearchParams,
  filters: DashboardPageFilters,
): void {
  const normalized = normalizeDashboardPageFilters(filters);
  setOrDelete(
    params,
    dashboardFiltersParam,
    normalized.length > 0 ? JSON.stringify(normalized) : '',
  );
}

export function countDashboardPageFilters(filters: DashboardPageFilters): number {
  return normalizeDashboardPageFilters(filters).length;
}

export function normalizeDashboardRange(value: string | null | undefined): string {
  return normalizeTimeRangeValue(value, defaultTimeRange);
}

export function normalizeDashboardPageFilters(filters: DashboardPageFilters): DashboardPageFilters {
  return filters.flatMap((filter) => {
    const column = normalizeFilterValue(filter.column);
    if (!isKnownFilterColumn(column)) return [];

    const allowedOperators = filterOperatorsForColumn(column);
    const operator = allowedOperators.some((option) => option.value === filter.operator)
      ? filter.operator
      : allowedOperators[0]?.value;
    if (!operator) return [];

    const valueType = filterColumnValueType(column);
    const value = normalizeFilterValueForType(filter.value, valueType);
    if (value === null) return [];

    return [{ column, operator, value }];
  });
}

export function createDashboardPageFilter(column = fallbackFilterColumn): MetricFilter {
  const normalizedColumn = isKnownFilterColumn(column) ? column : fallbackFilterColumn;
  const operator = filterOperatorsForColumn(normalizedColumn)[0]?.value ?? 'eq';
  const valueType = filterColumnValueType(normalizedColumn);
  return {
    column: normalizedColumn,
    operator,
    value: valueType === 'boolean' ? true : valueType === 'number' ? 0 : '',
  };
}

export function updateDashboardPageFilterColumn(
  filter: MetricFilter,
  column: string,
): MetricFilter {
  const next = createDashboardPageFilter(column);
  return {
    ...filter,
    column: next.column,
    operator: next.operator,
    value: next.value,
  };
}

export function dashboardPageFilterLabel(filter: MetricFilter): string {
  const column =
    filterColumnOptions.find((option) => option.value === filter.column)?.label ?? filter.column;
  const operator =
    filterOperatorsForColumn(filter.column).find((option) => option.value === filter.operator)
      ?.label ?? filter.operator;
  return `${column} ${operator} ${String(filter.value)}`;
}

export function applyPageFiltersToWidgets(
  widgets: WidgetDefinition[],
  pageFilters: DashboardPageFilters,
): WidgetDefinition[] {
  const globalFilters = normalizeDashboardPageFilters(pageFilters);
  if (globalFilters.length === 0) return widgets.map(cloneWidget);

  return widgets.map((widget) => {
    const nextWidget = cloneWidget(widget);
    if (nextWidget.kind !== 'query') return nextWidget;
    nextWidget.config.query.filters = mergeMetricFilters(
      globalFilters,
      nextWidget.config.query.filters ?? [],
    );
    return nextWidget;
  });
}

export function buildDashboardDrilldownHref(options: {
  projectId: string;
  range: string;
  pageFilters: DashboardPageFilters;
  widget: QueryWidgetDefinition;
  row?: Record<string, unknown>;
}): string {
  const params = new URLSearchParams();
  const range = normalizeDashboardRange(options.range);
  const facetState = filtersToTraceFacets([
    ...normalizeDashboardPageFilters(options.pageFilters),
    ...metricSemanticFilters(options.widget),
    ...(options.widget.config.query.filters ?? []),
    ...dimensionRowFilters(options.widget, options.row),
  ]);

  writeTraceQueryState(params, {
    query: '',
    searchMode: 'all',
    dateRange: range,
    facetState,
    filterState: [],
  });

  return workspaceProjectRoutes.traces(options.projectId, { search: params });
}

function metricSemanticFilters(widget: QueryWidgetDefinition): MetricFilter[] {
  return metricToTraceFilters[widget.config.query.metric]?.map((filter) => ({ ...filter })) ?? [];
}

function dimensionRowFilters(
  widget: QueryWidgetDefinition,
  row?: Record<string, unknown>,
): MetricFilter[] {
  if (!row || row.group_key === undefined || row.group_key === null) return [];
  const dimension = widgetDimension(widget);
  const column = dimension ? dimensionToFilterColumn[dimension] : undefined;
  if (!column) return [];
  const value = String(row.group_key).trim();
  if (!value || value === 'unknown' || value === 'none') return [];
  return [{ column, operator: 'eq', value }];
}

function filtersToTraceFacets(filters: MetricFilter[]): FacetState {
  const facets: FacetState = {};

  for (const filter of filters) {
    const value =
      typeof filter.value === 'string' ? filter.value.trim() : String(filter.value ?? '').trim();
    if (!value || filter.operator === 'neq') continue;

    const facetId = metricFilterToTraceFacet[filter.column];
    if (!facetId) continue;
    const facetValue = facetId === 'level' ? dashboardStatusToTraceLevel(value) : value;
    if (!facetValue) continue;
    facets[facetId] = [...new Set([...(facets[facetId] ?? []), facetValue])];
  }

  return facets;
}

function mergeMetricFilters(
  globalFilters: MetricFilter[],
  widgetFilters: MetricFilter[],
): MetricFilter[] {
  const seen = new Set<string>();
  const merged: MetricFilter[] = [];
  for (const filter of [...globalFilters, ...widgetFilters]) {
    const key = `${filter.column}:${filter.operator}:${String(filter.value)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...filter });
  }
  return merged;
}

function dashboardStatusToTraceLevel(status: string): string {
  const normalized = status.toUpperCase();
  if (normalized === 'ERROR') return 'error';
  if (normalized === 'OK') return 'ok';
  if (normalized === 'UNSET') return 'unknown';
  return status.toLowerCase();
}

function isKnownFilterColumn(column: string): boolean {
  return filterColumnOptions.some((option) => option.value === column);
}

function normalizeFilterValue(value: string): string {
  return value.trim();
}

function normalizeFilterValueForType(
  value: MetricFilter['value'],
  valueType: ReturnType<typeof filterColumnValueType>,
): MetricFilter['value'] | null {
  if (valueType === 'boolean') return value === true || value === 'true';

  if (valueType === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  const text = String(value ?? '').trim();
  return text ? text : null;
}

function setOrDelete(params: URLSearchParams, key: string, value: string): void {
  if (value.length > 0) params.set(key, value);
  else params.delete(key);
}
