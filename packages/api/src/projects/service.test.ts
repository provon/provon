import { describe, expect, it, vi } from 'vitest';
import type { ProjectSettings, ProjectSettingsStore } from '@provon/tenancy/project-settings';
import type { SessionUser } from '@provon/tenancy/session-user';
import { ProjectSettingsService } from './service.js';

describe('ProjectSettingsService', () => {
  it('projects page and member capabilities from effective access', async () => {
    const getSettings = vi.fn(async () => settings('OWNER'));
    const service = new ProjectSettingsService({ getSettings } as unknown as ProjectSettingsStore);

    const result = await service.getProjectForUser(user('OWNER'), 'project_1');

    expect(result?.capabilities).toEqual({
      canUpdateProject: true,
      canDeleteProject: true,
      canManageAccess: true,
    });
    expect(result?.members).toEqual([
      expect.objectContaining({
        userId: 'user_1',
        isCurrentUser: true,
        capabilities: {
          assignableOverrideRoles: ['OWNER', 'ADMIN'],
          canClearOverride: false,
        },
      }),
      expect.objectContaining({
        userId: 'user_2',
        isCurrentUser: false,
        capabilities: {
          assignableOverrideRoles: ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'],
          canClearOverride: false,
        },
      }),
    ]);
  });

  it('returns read-only capabilities for viewers', async () => {
    const getSettings = vi.fn(async () => settings('VIEWER'));
    const service = new ProjectSettingsService({ getSettings } as unknown as ProjectSettingsStore);

    const result = await service.getProjectForUser(user('VIEWER'), 'project_1');

    expect(result?.capabilities).toEqual({
      canUpdateProject: false,
      canDeleteProject: false,
      canManageAccess: false,
    });
    expect(
      result?.members.every(
        (member) =>
          member.capabilities.assignableOverrideRoles.length === 0 &&
          !member.capabilities.canClearOverride,
      ),
    ).toBe(true);
  });

  it('rejects a self override that would remove member-management access', async () => {
    const setMemberRole = vi.fn();
    const service = new ProjectSettingsService({
      getSettings: vi.fn(async () => settings('OWNER')),
      setMemberRole,
    } as unknown as ProjectSettingsStore);

    await expect(
      service.setProjectMemberRoleForUser(user('OWNER'), 'project_1', {
        userId: 'user_1',
        role: 'MEMBER',
      }),
    ).rejects.toThrow('Forbidden');
    expect(setMemberRole).not.toHaveBeenCalled();
  });

  it('allows a locked-out owner to clear their own restrictive override', async () => {
    const removeMemberRole = vi.fn();
    const lockedSettings = settings('MEMBER');
    lockedSettings.members[0] = {
      ...lockedSettings.members[0]!,
      overrideRole: 'MEMBER',
      effectiveRole: 'MEMBER',
      projectMembershipId: 'project_membership_1',
    };
    const service = new ProjectSettingsService({
      getSettings: vi.fn(async () => lockedSettings),
      removeMemberRole,
    } as unknown as ProjectSettingsStore);

    await service.removeProjectMemberRoleForUser(user('MEMBER'), 'project_1', {
      userId: 'user_1',
    });

    expect(removeMemberRole).toHaveBeenCalledWith({
      projectId: 'project_1',
      userId: 'user_1',
    });
  });
});

function settings(role: ProjectSettings['role']): ProjectSettings {
  return {
    id: 'project_1',
    organizationId: 'org_1',
    slug: 'project',
    name: 'Project',
    description: 'Description',
    role,
    members: [
      {
        projectMembershipId: null,
        organizationMembershipId: 'organization_membership_1',
        userId: 'user_1',
        email: 'owner@example.com',
        name: 'Owner',
        organizationRole: 'OWNER',
        overrideRole: null,
        effectiveRole: 'OWNER',
      },
      {
        projectMembershipId: null,
        organizationMembershipId: 'organization_membership_2',
        userId: 'user_2',
        email: 'member@example.com',
        name: 'Member',
        organizationRole: 'MEMBER',
        overrideRole: null,
        effectiveRole: 'MEMBER',
      },
    ],
  };
}

function user(role: ProjectSettings['role']): SessionUser {
  return {
    id: 'user_1',
    email: 'owner@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: 'org_1',
        slug: 'organization',
        name: 'Organization',
        kind: 'standard',
        role: 'OWNER',
        projects: [
          {
            id: 'project_1',
            slug: 'project',
            name: 'Project',
            role,
            activatedAt: null,
          },
        ],
      },
    ],
  };
}
