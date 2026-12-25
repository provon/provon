import { describe, expect, it } from 'vitest';
import type { WidgetDefinition } from '@provon/observability/dashboards/definition';
import { DEFAULT_SEARCH_WIDGET } from '@provon/observability/dashboards/template';
import {
  applyPageFiltersToWidgets,
  buildDashboardDrilldownHref,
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

    const href = buildDashboardDrilldownHref({
      projectId: 'project_1',
      range: '7d',
      pageFilters: cloneDashboardPageFilters(),
      widget,
    });

    const url = new URL(href, 'http://localhost');
    expect(url.pathname).toBe('/projects/project_1/sessions');
    expect(url.searchParams.get('range')).toBe('7d');
    expect(url.searchParams.getAll('status')).toEqual(['error']);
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

    const href = buildDashboardDrilldownHref({
      projectId: 'project_1',
      range: '24h',
      pageFilters: cloneDashboardPageFilters([
        { column: 'environment', operator: 'eq', value: 'prod' },
      ]),
      widget,
      row: { group_key: 'gpt-4o-mini' },
    });

    const url = new URL(href, 'http://localhost');
    expect(url.searchParams.get('range')).toBe('24h');
    expect(url.searchParams.getAll('environment')).toEqual(['prod']);
    expect(url.searchParams.getAll('status')).toEqual(['ok']);
    expect(url.searchParams.getAll('model')).toEqual(['gpt-4o-mini']);
  });
});

describe('dashboard page filter model', () => {
  it('leaves search widgets independent of page filters', () => {
    expect(
      applyPageFiltersToWidgets(
        [DEFAULT_SEARCH_WIDGET],
        [{ column: 'environment', operator: 'eq', value: 'prod' }],
      ),
    ).toEqual([DEFAULT_SEARCH_WIDGET]);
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
