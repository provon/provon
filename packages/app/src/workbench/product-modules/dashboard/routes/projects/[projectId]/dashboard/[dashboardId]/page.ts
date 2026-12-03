import type { Load } from '@sveltejs/kit';
import { loadDashboardPage } from '../load-dashboard-page';

export const load: Load<{ projectId: string; dashboardId: string }> = async ({
  fetch,
  params,
  parent,
  url,
}) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  return loadDashboardPage({
    fetch,
    projectId,
    projectSlug,
    url,
    dashboardId: params.dashboardId,
  });
};
