import type { ApiClient } from './client';
import type {
  CreateProjectDashboardRequest,
  ProjectDashboard,
  ProjectDashboardList,
  ProjectDashboardOverview,
  UpdateProjectDashboardRequest,
  QueryWidgetDefinition,
} from '@provon/observability/dashboards/definition';

export function getDashboardOverview(
  client: ApiClient,
  dashboardId?: string | null,
): Promise<ProjectDashboardOverview> {
  return client.get<ProjectDashboardOverview>('/dashboard-overview', {
    dashboardId: dashboardId || undefined,
  });
}

export function createDashboard(
  client: ApiClient,
  payload: CreateProjectDashboardRequest = {},
): Promise<ProjectDashboard> {
  return client.post<ProjectDashboard>('/dashboards', payload);
}

export function getDashboard(client: ApiClient, dashboardId: string): Promise<ProjectDashboard> {
  return client.get<ProjectDashboard>(`/dashboards/${encodeURIComponent(dashboardId)}`);
}

export function saveDashboard(
  client: ApiClient,
  dashboardId: string,
  payload: UpdateProjectDashboardRequest,
): Promise<ProjectDashboard> {
  return client.patch<ProjectDashboard>(`/dashboards/${encodeURIComponent(dashboardId)}`, payload);
}

export function deleteDashboard(
  client: ApiClient,
  dashboardId: string,
): Promise<ProjectDashboardList> {
  return client.delete<ProjectDashboardList>(`/dashboards/${encodeURIComponent(dashboardId)}`);
}

export function setDefaultDashboard(
  client: ApiClient,
  dashboardId: string,
): Promise<ProjectDashboardList> {
  return client.put<ProjectDashboardList>('/default-dashboard', { dashboardId });
}

export function streamDashboard(
  client: ApiClient,
  params: { range?: string; widgets: QueryWidgetDefinition[] },
  init: Pick<RequestInit, 'signal'> = {},
): Promise<Response> {
  return client.rawRequest('POST', '/dashboard-queries', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal: init.signal,
  });
}
