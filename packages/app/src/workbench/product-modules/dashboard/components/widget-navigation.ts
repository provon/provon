import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';
import type { TraceExplorerListFilters } from '$lib/observability/trace-explorer.svelte';
import {
  buildDashboardDrilldownFilters,
  type DashboardPageFilters,
} from './dashboard-filter-model';

export interface WidgetDrilldownTarget {
  kind: 'trace-list';
  filters: TraceExplorerListFilters;
}

/** Navigation follows the data source and dimensions, not the display. */
export function widgetDrilldown(input: {
  projectSlug: string;
  range: string;
  pageFilters: DashboardPageFilters;
  widget: QueryWidgetDefinition;
  row?: Record<string, unknown>;
}): WidgetDrilldownTarget {
  return { kind: 'trace-list', filters: buildDashboardDrilldownFilters(input) };
}
