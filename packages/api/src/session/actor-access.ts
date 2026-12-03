import { ForbiddenError } from '@provon/auth/resolver';
import { membershipRoleAtLeast, type MembershipRole } from '@provon/auth/access/roles';
import type { RequestContext } from '@provon/auth/request-context';
import { type WorkspaceOrganization, type WorkspaceProject } from '@provon/tenancy/workspace-store';

export function filterOrganizationsForActor(
  organizations: WorkspaceOrganization[],
  requestContext: RequestContext,
): WorkspaceOrganization[] {
  if (requestContext.actor.type === 'system') return organizations;
  if (requestContext.actor.type === 'api_key') {
    return organizations.filter(
      (organization) => organization.id === requestContext.organizationId,
    );
  }

  const readableIds = new Set(
    requestContext.actor.workspace.organizations
      .filter((organization) => membershipRoleAtLeast(organization.role, 'VIEWER'))
      .map((organization) => organization.id),
  );
  return organizations.filter((organization) => readableIds.has(organization.id));
}

export function filterProjectsForActor(
  projects: WorkspaceProject[],
  requestContext: RequestContext,
  organizationId?: string,
): WorkspaceProject[] {
  if (requestContext.actor.type === 'system') return projects;
  if (requestContext.actor.type === 'api_key') {
    return projects.filter((project) => project.id === requestContext.projectId);
  }

  const readableProjectIds = new Set<string>();
  for (const organizationAccess of requestContext.actor.workspace.organizations) {
    if (organizationId && organizationAccess.id !== organizationId) continue;
    if (!membershipRoleAtLeast(organizationAccess.role, 'VIEWER')) continue;
    for (const project of organizationAccess.projects) {
      if (membershipRoleAtLeast(project.role, 'VIEWER')) readableProjectIds.add(project.id);
    }
  }
  return projects.filter((project) => readableProjectIds.has(project.id));
}

export function assertOrganizationReadable(
  requestContext: RequestContext,
  organizationId: string,
): void {
  if (isSystemOwner(requestContext)) return;
  const organizationAccess =
    requestContext.actor.type === 'user'
      ? requestContext.actor.workspace.organizations.find(
          (organization) => organization.id === organizationId,
        )
      : undefined;
  if (organizationAccess) {
    if (membershipRoleAtLeast(organizationAccess.role, 'VIEWER')) return;
    throw new ForbiddenError('actor cannot read organization');
  }
  if (organizationId === requestContext.organizationId) return;
  throw new ForbiddenError('actor cannot read organization');
}

export function assertOrganizationProjectCreateAllowed(
  requestContext: RequestContext,
  organizationId: string,
): void {
  if (isSystemOwner(requestContext)) return;
  const organizationAccess =
    requestContext.actor.type === 'user'
      ? requestContext.actor.workspace.organizations.find(
          (organization) => organization.id === organizationId,
        )
      : undefined;
  if (organizationAccess && membershipRoleAtLeast(organizationAccess.role, 'MEMBER')) return;
  throw new ForbiddenError('actor cannot create projects in organization');
}

export function isSystemOwner(requestContext: RequestContext): boolean {
  return requestContext.actor.type === 'system';
}

export function organizationRoleForActor(
  requestContext: RequestContext,
  organizationId: string,
): MembershipRole {
  if (requestContext.actor.type === 'system') return 'OWNER';
  if (requestContext.actor.type === 'api_key') return 'VIEWER';
  return (
    requestContext.actor.workspace.organizations.find(
      (organization) => organization.id === organizationId,
    )?.role ?? 'VIEWER'
  );
}

export function projectRoleForActor(
  requestContext: RequestContext,
  projectId: string,
): MembershipRole {
  if (requestContext.actor.type === 'system') return 'OWNER';
  if (requestContext.actor.type === 'api_key') return 'VIEWER';
  for (const organization of requestContext.actor.workspace.organizations) {
    const project = organization.projects.find((candidate) => candidate.id === projectId);
    if (project) return project.role;
  }
  return 'VIEWER';
}

export function requireActorUserId(requestContext: RequestContext): string {
  if (requestContext.actor.type !== 'user') {
    throw new ForbiddenError('workspace operation requires a user actor');
  }
  return requestContext.actor.userId;
}
