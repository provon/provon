import type { Load } from '@sveltejs/kit';
import { loadDashboardPage } from './load-dashboard-page';

export const load: Load<{ projectId: string }> = async ({ fetch, parent, url }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  return loadDashboardPage({
    fetch,
    projectId,
    projectSlug,
    url,
  });
};
