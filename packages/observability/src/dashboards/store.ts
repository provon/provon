/**
 * Project dashboard persistence port.
 *
 * The dashboard vocabulary — definitions, widgets, normalization, the seeded
 * template — is owned by this package, so the port that reads and writes
 * dashboards belongs here too. Declaring it in `@provon/api` made the HTTP
 * routes the owner of a persistence contract they only consume, and left
 * `@provon/meta-store` implementing an interface that no domain declared.
 *
 * The Drizzle adapter lives in `@provon/meta-store`; a composition root binds
 * the two.
 */
import type {
  CreateProjectDashboardRequest,
  ProjectDashboard,
  ProjectDashboardList,
  ProjectDashboardOverview,
  UpdateProjectDashboardRequest,
} from './definition.js';

export interface ProjectDashboardStore {
  listProjectDashboards(projectId: string): Promise<ProjectDashboardList>;
  getProjectDashboardOverview(
    projectId: string,
    dashboardId?: string,
  ): Promise<ProjectDashboardOverview>;
  createProjectDashboard(
    projectId: string,
    input: CreateProjectDashboardRequest,
  ): Promise<ProjectDashboard>;
  getProjectDashboard(projectId: string, dashboardId: string): Promise<ProjectDashboard | null>;
  updateProjectDashboard(
    projectId: string,
    dashboardId: string,
    input: UpdateProjectDashboardRequest,
  ): Promise<ProjectDashboard | null>;
  deleteProjectDashboard(
    projectId: string,
    dashboardId: string,
  ): Promise<ProjectDashboardList | null>;
  setProjectDefaultDashboard(
    projectId: string,
    dashboardId: string,
  ): Promise<ProjectDashboardList | null>;
}
