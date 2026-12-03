import { error } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import { configuredDashboardDefaultTimeRange } from '../../../../components/dashboard-default-time-range';
import { getDashboardOverview } from '$lib/api/dashboard';
import { getProject } from '$lib/api/projects';
import type { WorkspaceProject } from '@provon/api/workbench/api-types';
import {
  dashboardPageFiltersFromSearchParams,
  normalizeDashboardRange,
} from '../../../../components/dashboard-filter-model';

export type DashboardPageData = Awaited<ReturnType<typeof loadDashboardPage>> & {
  project: WorkspaceProject;
};

export async function loadDashboardPage(input: {
  fetch: typeof fetch;
  projectId: string;
  projectSlug: string;
  url: URL;
  dashboardId?: string;
}) {
  const { projectId, projectSlug } = input;
  const range = normalizeDashboardRange(
    input.url.searchParams.get('range') ?? configuredDashboardDefaultTimeRange(),
  );
  const pageFilters = dashboardPageFiltersFromSearchParams(input.url.searchParams);
  const client = new ApiClient({ fetch: input.fetch }).withProject(projectId);
  const [overview, project] = await Promise.all([
    getDashboardOverview(client, input.dashboardId),
    getProject(client),
  ]);
  if (!project) throw error(404, 'Project not found');
  if (!overview.dashboard) throw error(404, 'Dashboard not found');

  return {
    projectId,
    projectSlug,
    canEdit: project.capabilities.canUpdateProject,
    range,
    pageFilters,
    dashboard: overview.dashboard,
    dashboards: overview.dashboards,
    defaultDashboardId: overview.defaultDashboardId,
  };
}
