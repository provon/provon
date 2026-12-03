import {
  MEMBERSHIP_ROLES,
  canManageMembershipRole,
  membershipRoleAtLeast,
  type MembershipRole,
} from '@provon/auth/access/roles';
import { hasPermission } from '@provon/auth/access/permissions';
import { ForbiddenError } from '@provon/auth/resolver';
import type { ProjectSettingsStore } from '@provon/tenancy/project-settings';
import type { SessionUser } from '@provon/tenancy/session-user';
import { assertProjectPermission } from '../auth/session-authorization.js';

export class ProjectSettingsService {
  constructor(private readonly projectSettingsStore: ProjectSettingsStore) {}

  async getProjectForUser(user: SessionUser, projectId: string) {
    assertProjectPermission(user, projectId, 'project:read');
    const project = await this.projectSettingsStore.getSettings({ userId: user.id, projectId });
    if (!project) return null;

    const canManageAccess =
      hasPermission(project.role, 'project:members:write') &&
      membershipRoleAtLeast(project.role, 'ADMIN');

    return {
      ...project,
      members: project.members.map((member) => {
        const isCurrentUser = member.userId === user.id;
        const canManageMember =
          canManageAccess && canManageMembershipRole(project.role, member.organizationRole);
        return {
          ...member,
          isCurrentUser,
          capabilities: {
            assignableOverrideRoles: canManageMember
              ? MEMBERSHIP_ROLES.filter(
                  (role) =>
                    canManageMembershipRole(project.role, role) &&
                    (!isCurrentUser || hasPermission(role, 'project:members:write')),
                )
              : [],
            canClearOverride:
              member.overrideRole !== null &&
              ((canManageAccess && canManageMembershipRole(project.role, member.overrideRole)) ||
                (isCurrentUser && hasPermission(member.organizationRole, 'project:members:write'))),
          },
        };
      }),
      capabilities: {
        canUpdateProject: hasPermission(project.role, 'project:update'),
        canDeleteProject: hasPermission(project.role, 'project:delete'),
        canManageAccess,
      },
    };
  }

  async updateProjectForUser(
    user: SessionUser,
    projectId: string,
    input: { slug?: string | null; name?: string | null; description?: string | null },
  ) {
    assertProjectPermission(user, projectId, 'project:update');
    return this.projectSettingsStore.updateSettings({ projectId, ...input });
  }

  async deleteProjectForUser(user: SessionUser, projectId: string) {
    assertProjectPermission(user, projectId, 'project:delete');
    return this.projectSettingsStore.deleteProject({ projectId });
  }

  async setProjectMemberRoleForUser(
    user: SessionUser,
    projectId: string,
    input: { userId: string; role: MembershipRole },
  ) {
    assertProjectPermission(user, projectId, 'project:members:write');
    const project = await this.requireProject(user, projectId);
    const member = project.members.find((candidate) => candidate.userId === input.userId);
    if (
      !member ||
      !membershipRoleAtLeast(project.role, 'ADMIN') ||
      !canManageMembershipRole(project.role, member.organizationRole) ||
      !canManageMembershipRole(project.role, input.role) ||
      (member.userId === user.id && !hasPermission(input.role, 'project:members:write'))
    ) {
      throw new ForbiddenError('Forbidden');
    }
    return this.projectSettingsStore.setMemberRole({
      projectId,
      userId: input.userId,
      role: input.role,
    });
  }

  async removeProjectMemberRoleForUser(
    user: SessionUser,
    projectId: string,
    input: { userId: string },
  ) {
    const project = await this.requireProject(user, projectId);
    const member = project.members.find((candidate) => candidate.userId === input.userId);
    const canRestoreOwnInheritedAccess =
      member?.userId === user.id &&
      member.overrideRole !== null &&
      hasPermission(member.organizationRole, 'project:members:write');
    if (!canRestoreOwnInheritedAccess) {
      assertProjectPermission(user, projectId, 'project:members:write');
    }
    if (
      !member ||
      member.overrideRole === null ||
      (!canRestoreOwnInheritedAccess &&
        (!membershipRoleAtLeast(project.role, 'ADMIN') ||
          !canManageMembershipRole(project.role, member.overrideRole)))
    ) {
      throw new ForbiddenError('Forbidden');
    }
    return this.projectSettingsStore.removeMemberRole({
      projectId,
      userId: input.userId,
    });
  }

  private async requireProject(user: SessionUser, projectId: string) {
    const project = await this.projectSettingsStore.getSettings({ userId: user.id, projectId });
    if (!project) throw new ForbiddenError('Forbidden');
    return project;
  }
}
