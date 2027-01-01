/**
 * Project authorization for session-authenticated routes.
 *
 * These `assert*` helpers throw {@link ForbiddenError}, which the session route
 * wrapper turns into a 403. That is the opposite convention from the `require*`
 * helpers in `request-authorization.ts`, which return a `Response | null` for
 * routes that also accept API keys.
 *
 * The two used to share the name `requireProjectPermission` with different
 * signatures and different failure modes, so the prefix now marks which is
 * which: `assert*` throws, `require*` returns.
 */
import { ForbiddenError } from '@provon/auth/resolver';
import { hasPermission, type Permission } from '@provon/auth/access/permissions';
import { findProjectRole, type SessionUser } from '@provon/tenancy/session-user';

export function assertProjectPermission(
  user: SessionUser,
  projectId: string,
  permission: Permission,
) {
  const role = findProjectRole(user.organizations, projectId);
  if (!role || !hasPermission(role, permission)) throw new ForbiddenError('Forbidden');
}

export function assertProjectOrganizationId(user: SessionUser, projectId: string): string {
  for (const organization of user.organizations) {
    if (organization.projects.some((project) => project.id === projectId)) return organization.id;
  }
  throw new ForbiddenError('Forbidden');
}

/** Organization role check for session-authenticated organization configuration. */
export function assertOrganizationPermission(
  user: SessionUser,
  organizationId: string,
  permission: Permission,
) {
  const organization = user.organizations.find((candidate) => candidate.id === organizationId);
  if (!organization || !hasPermission(organization.role, permission)) {
    throw new ForbiddenError('Forbidden');
  }
  return organization;
}
