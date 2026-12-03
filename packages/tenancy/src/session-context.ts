import type { RequestContext } from '@provon/auth/request-context';
import { findProjectAccess, firstProjectAccess, type SessionUser } from './session-user.js';

export function resolveSessionRequestContext(
  user: SessionUser,
  requestedProjectId?: string,
): RequestContext | null {
  const projectAccess =
    requestedProjectId !== undefined
      ? findProjectAccess(user.organizations, requestedProjectId)
      : firstProjectAccess(user.organizations);
  if (!projectAccess) return null;
  return {
    organizationId: projectAccess.organization.id,
    projectId: projectAccess.project.id,
    actor: {
      type: 'user',
      userId: user.id,
      workspace: {
        canCreateOrganizations: user.canCreateOrganizations,
        organizations: user.organizations.map((organization) => ({
          id: organization.id,
          role: organization.role,
          projects: organization.projects.map((project) => ({
            id: project.id,
            role: project.role,
          })),
        })),
      },
    },
  };
}
