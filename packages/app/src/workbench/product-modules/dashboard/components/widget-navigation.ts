import type {
  MetricFilter,
  QueryWidgetDefinition,
} from '@provon/observability/dashboards/definition';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import {
  buildDashboardDrilldownHref,
  normalizeDashboardRange,
  type DashboardPageFilters,
} from './dashboard-filter-model';

/** Navigation follows the data source and dimensions, not the display. */
export function widgetDrilldownHref(input: {
  projectSlug: string;
  range: string;
  pageFilters: DashboardPageFilters;
  widget: QueryWidgetDefinition;
  row?: Record<string, unknown>;
}): string {
  if (input.widget.config.query.view !== 'findings') {
    return buildDashboardDrilldownHref({ ...input, projectId: input.projectSlug });
  }
  const dimensions = input.widget.config.query.dimensions ?? [];
  const findingIndex = dimensions.indexOf('finding');
  if (findingIndex >= 0 && input.row) {
    const id =
      input.row.finding ?? input.row[`dimension_${findingIndex}_key`] ?? input.row.group_key;
    if (id) return workspaceProjectRoutes.finding(input.projectSlug, String(id));
  }
  const search = new URLSearchParams({ range: normalizeDashboardRange(input.range) });
  const filters: MetricFilter[] = [...(input.widget.config.query.filters ?? [])];
  for (const [index, dimension] of dimensions.entries()) {
    if (!input.row || !['severity', 'category'].includes(dimension)) continue;
    const value =
      input.row[dimension] ?? input.row[`dimension_${index}_key`] ?? input.row.group_key;
    if (value !== undefined && value !== null)
      filters.push({ column: dimension, operator: 'eq', value: String(value) });
  }
  for (const filter of filters) {
    if (filter.operator === 'eq' && ['queue', 'severity', 'category'].includes(filter.column)) {
      search.set(filter.column, String(filter.value));
    }
  }
  return workspaceProjectRoutes.findings(input.projectSlug, { search });
}
