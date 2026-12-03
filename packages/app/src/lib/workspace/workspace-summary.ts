import type { Session } from '@provon/api/auth/types';
import type { SessionUser, WorkspaceSummary } from '@provon/api/workbench/api-types';

export const WORKSPACE_DATA_DEPENDENCY = 'provon:workspace';

/** Data returned by the Workbench root layout to every route load. */
export type WorkspaceLayoutData = {
  session: Session | null;
  workspace: WorkspaceSummary | null;
};

export function workspaceSummaryFromSession(user: SessionUser): WorkspaceSummary {
  return {
    organizations: user.organizations.map((organization) => ({
      id: organization.id,
      slug: organization.slug,
      name: organization.name ?? organization.id,
      kind: organization.kind ?? 'standard',
      role: organization.role,
    })),
    projects: user.organizations.flatMap((organization) =>
      organization.projects.map((project) => ({
        id: project.id,
        slug: project.slug,
        organizationId: organization.id,
        name: project.name,
        description: '',
        activatedAt: project.activatedAt,
        role: project.role,
      })),
    ),
  };
}
