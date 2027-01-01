import { describe, expect, it } from 'vitest';
import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
import { DEFAULT_DASHBOARD_WIDGETS } from '@provon/observability/dashboards/template';
import {
  applyPageFiltersToWidgets,
  buildDashboardDrilldownFilters,
  cloneDashboardPageFilters,
  dashboardPageFiltersFromSearchParams,
  writeDashboardPageFiltersToSearchParams,
} from './dashboard-filter-model';

describe('dashboard drilldown filters', () => {
  it('converts error metric widgets into trace error facets', () => {
    const widget: WidgetDefinition = {
      id: 'error-count-summary',
      title: 'Errors',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'error_count',
        },
        presentation: { display: 'metric' },
      },
    };

    const filters = buildDashboardDrilldownFilters({
      range: '7d',
      pageFilters: cloneDashboardPageFilters(),
      widget,
    });

    expect(filters).toMatchObject({
      query: '',
      searchMode: 'all',
      dateRange: '7d',
      facetState: { level: ['error'] },
      filterState: [],
      issue: 'all',
    });
  });

  it('converts failed conversation widgets into an error facet', () => {
    const widget: WidgetDefinition = {
      id: 'failed-sessions-kpi',
      title: 'Failed sessions',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'failed_conversations',
        },
        presentation: { display: 'metric' },
      },
    };

    const filters = buildDashboardDrilldownFilters({
      range: '7d',
      pageFilters: cloneDashboardPageFilters(),
      widget,
    });

    expect(filters).toMatchObject({
      dateRange: '7d',
      facetState: { level: ['error'] },
      filterState: [],
      issue: 'all',
    });
  });

  it('combines page filters, widget filters, and row drilldown facets', () => {
    const widget: WidgetDefinition = {
      id: 'top-models',
      title: 'Top Models',
      kind: 'query',
      layout: { columnSpan: 6, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_tokens',
          dimensions: ['model'],
          filters: [{ column: 'status', operator: 'eq', value: 'OK' }],
        },
        presentation: { display: 'table' },
      },
    };

    const filters = buildDashboardDrilldownFilters({
      range: '24h',
      pageFilters: cloneDashboardPageFilters([
        { column: 'environment', operator: 'eq', value: 'prod' },
      ]),
      widget,
      row: { group_key: 'gpt-4o-mini' },
    });

    expect(filters).toMatchObject({
      dateRange: '24h',
      facetState: {
        environment: ['prod'],
        level: ['ok'],
        model: ['gpt-4o-mini'],
      },
    });
  });
});

describe('dashboard page filter model', () => {
  it('applies dashboard filters to both usage chart types', () => {
    const filters = [{ column: 'environment', operator: 'eq', value: 'prod' }] as const;
    const widgets = applyPageFiltersToWidgets(DEFAULT_DASHBOARD_WIDGETS, [...filters]);
    expect(widgets.map((widget) => widget.config.query.filters)).toEqual([filters, filters]);
  });
  it('serializes page filter conditions into a single URL parameter', () => {
    const params = new URLSearchParams();

    writeDashboardPageFiltersToSearchParams(params, [
      { column: 'environment', operator: 'eq', value: 'prod' },
      { column: 'request_model', operator: 'contains', value: 'gpt-4o' },
    ]);

    expect(params.has('df')).toBe(true);
    expect(dashboardPageFiltersFromSearchParams(params)).toEqual([
      { column: 'environment', operator: 'eq', value: 'prod' },
      { column: 'request_model', operator: 'contains', value: 'gpt-4o' },
    ]);
  });

  it('drops incomplete and unsupported page filter conditions', () => {
    const params = new URLSearchParams();
    params.set(
      'df',
      JSON.stringify([
        { column: 'environment', operator: 'eq', value: '  ' },
        { column: 'unknown_column', operator: 'eq', value: 'prod' },
        { column: 'input_tokens', operator: 'gte', value: '250' },
      ]),
    );

    expect(dashboardPageFiltersFromSearchParams(params)).toEqual([
      { column: 'input_tokens', operator: 'gte', value: 250 },
    ]);
  });
});
