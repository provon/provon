import {
  createProjectDashboard,
  deleteProjectDashboard,
  getProjectDashboard,
  getProjectDashboardOverview,
  listProjectDashboards,
  setProjectDefaultDashboard,
  updateProjectDashboard,
} from '@provon/meta-store/dashboards/dashboard-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { ProjectDashboardStore } from '@provon/observability/dashboards/store';

export function createMetaStoreProjectDashboardStore(metaDb: unknown): ProjectDashboardStore {
  const db = metaDb as MetaDb;
  return {
    listProjectDashboards: (projectId) => listProjectDashboards(db, projectId),
    getProjectDashboardOverview: (projectId, dashboardId) =>
      getProjectDashboardOverview(db, { projectId, dashboardId }),
    createProjectDashboard: (projectId, input) =>
      createProjectDashboard(db, { projectId, ...input }),
    getProjectDashboard: (projectId, dashboardId) =>
      getProjectDashboard(db, { projectId, dashboardId }),
    updateProjectDashboard: (projectId, dashboardId, input) =>
      updateProjectDashboard(db, { projectId, dashboardId, ...input }),
    deleteProjectDashboard: (projectId, dashboardId) =>
      deleteProjectDashboard(db, { projectId, dashboardId }),
    setProjectDefaultDashboard: (projectId, dashboardId) =>
      setProjectDefaultDashboard(db, { projectId, dashboardId }),
  };
}
