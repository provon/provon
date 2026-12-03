import type { WorkspaceProject } from '@provon/api/workbench/api-types';
import type { WorkspaceLayoutData } from '$lib/workspace/workspace-summary';
import type { Load } from '@sveltejs/kit';

interface OrganizationHomeData {
  organizationName: string;
  organizationSlug: string;
  projects: WorkspaceProject[];
}

export const load = (async ({ parent }) => {
  const { workspace, organizationId, organizationSlug } =
    (await parent()) as WorkspaceLayoutData & {
      organizationId: string;
      organizationSlug: string;
    };
  const organization = workspace?.organizations.find(
    (candidate) => candidate.id === organizationId,
  );

  return {
    organizationName: organization?.name ?? organizationSlug,
    organizationSlug,
    projects:
      workspace?.projects.filter((project) => project.organizationId === organizationId) ?? [],
  } satisfies OrganizationHomeData;
}) satisfies Load<Record<string, string>>;
