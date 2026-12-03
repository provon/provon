import { describe, expect, it, vi } from 'vitest';
import type {
  CreateOrganizationInvitationInput,
  OrganizationSettings,
  OrganizationSettingsStore,
} from '@provon/tenancy/organization-settings';
import type { AuthEmailDeliveryAdapter } from '@provon/auth/email-tokens/delivery';
import type { SessionUser } from '@provon/tenancy/session-user';
import { OrganizationManagementService } from './service.js';

describe('OrganizationManagementService', () => {
  it('creates an invitation and delivers it by email', async () => {
    const createInvitation = vi.fn(async (input: CreateOrganizationInvitationInput) => ({
      id: input.id,
      organizationId: input.organizationId,
      email: input.email,
      role: input.role,
      invitedByUserId: input.inviterUserId,
      invitedByEmail: 'owner@example.com',
      acceptedByUserId: null,
      expiresAt: input.expiresAt,
      acceptedAt: null,
      revokedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    }));
    const deliver = vi.fn(async (email: { to: string; subject: string; url: string }) => ({
      ...email,
      delivery: 'test',
    }));
    const emailDelivery = { deliver } as unknown as AuthEmailDeliveryAdapter;
    const service = new OrganizationManagementService({
      organizationSettingsStore: { createInvitation } as unknown as OrganizationSettingsStore,
      appUrl: 'https://app.example/',
      emailDelivery,
    });

    const result = await service.createOrganizationInvitationForUser(owner(), 'org_1', {
      email: 'member@example.com',
      role: 'MEMBER',
    });

    expect(createInvitation).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org_1',
        email: 'member@example.com',
        role: 'MEMBER',
        inviterUserId: 'user_1',
        tokenHash: expect.any(String),
      }),
    );
    expect(createInvitation.mock.calls[0]![0]).not.toHaveProperty('baseUrl');
    expect(result).not.toHaveProperty('inviteUrl');
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'member@example.com',
        subject: expect.stringContaining('invited'),
        url: expect.stringMatching(/^https:\/\/app\.example\/invite\/.+/),
      }),
    );
  });

  it('rejects roles the actor cannot manage before persistence', async () => {
    const createInvitation = vi.fn();
    const service = new OrganizationManagementService({
      organizationSettingsStore: { createInvitation } as unknown as OrganizationSettingsStore,
    });

    await expect(
      service.createOrganizationInvitationForUser(
        { ...owner(), organizations: [{ ...owner().organizations[0]!, role: 'ADMIN' }] },
        'org_1',
        { email: 'owner@example.com', role: 'OWNER' },
      ),
    ).rejects.toThrow('Forbidden');
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('projects organization and member capabilities from the actor role', async () => {
    const getSettings = vi.fn(async () => settings('ADMIN'));
    const service = new OrganizationManagementService({
      organizationSettingsStore: { getSettings } as unknown as OrganizationSettingsStore,
    });

    const result = await service.getOrganizationForUser({ id: 'user_admin' }, 'org_1');

    expect(result?.capabilities).toEqual({
      canUpdateProfile: true,
      canInviteMembers: true,
      assignableInvitationRoles: ['ADMIN', 'MEMBER', 'VIEWER'],
    });
    expect(result?.members).toEqual([
      expect.objectContaining({
        id: 'membership_owner',
        isCurrentUser: false,
        capabilities: { assignableRoles: [], canRemove: false },
      }),
      expect.objectContaining({
        id: 'membership_admin',
        isCurrentUser: true,
        capabilities: {
          assignableRoles: ['ADMIN', 'MEMBER', 'VIEWER'],
          canRemove: true,
        },
      }),
    ]);
    expect(result?.invitations[0]?.capabilities.canRevoke).toBe(true);
  });

  it('disables invitations at the injected limit without removing existing members', async () => {
    const service = new OrganizationManagementService({
      organizationSettingsStore: {
        getSettings: async () => settings('ADMIN'),
      } as unknown as OrganizationSettingsStore,
      operationPolicy: {
        assertCreateOrganization: async () => {},
        assertCreateProject: async () => {},
        resolveOrganizationMemberLimit: async () => 2,
      },
    });
    const result = await service.getOrganizationForUser({ id: 'user_admin' }, 'org_1');
    expect(result?.memberLimit).toBe(2);
    expect(result?.members).toHaveLength(2);
    expect(result?.capabilities.canInviteMembers).toBe(false);
  });

  it('rejects invitations at capacity before writing or sending email', async () => {
    const createInvitation = vi.fn();
    const service = new OrganizationManagementService({
      organizationSettingsStore: {
        getSettings: async () => settings('OWNER'),
        createInvitation,
      } as unknown as OrganizationSettingsStore,
      operationPolicy: {
        assertCreateOrganization: async () => {},
        assertCreateProject: async () => {},
        resolveOrganizationMemberLimit: async () => 2,
      },
    });
    await expect(
      service.createOrganizationInvitationForUser(owner(), 'org_1', {
        email: 'new@example.com',
        role: 'MEMBER',
      }),
    ).rejects.toMatchObject({ limit: 2 });
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('looks up the invitation organization and supplies the current limit to the atomic acceptance', async () => {
    const acceptInvitation = vi.fn(async () => ({ organizationId: 'org_1', role: 'MEMBER' }));
    const resolveOrganizationMemberLimit = vi.fn(async () => 5);
    const service = new OrganizationManagementService({
      organizationSettingsStore: {
        getInvitationByTokenHash: async () => settings('OWNER').invitations[0]!,
        acceptInvitation,
      } as unknown as OrganizationSettingsStore,
      operationPolicy: {
        assertCreateOrganization: async () => {},
        assertCreateProject: async () => {},
        resolveOrganizationMemberLimit,
      },
    });
    await service.acceptOrganizationInvitation({ id: 'new_user' }, 'valid-token');
    expect(resolveOrganizationMemberLimit).toHaveBeenCalledWith('org_1');
    expect(acceptInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'new_user', maxMembers: 5 }),
    );
  });

  it('returns read-only capabilities for viewers', async () => {
    const getSettings = vi.fn(async () => settings('VIEWER'));
    const service = new OrganizationManagementService({
      organizationSettingsStore: { getSettings } as unknown as OrganizationSettingsStore,
    });

    const result = await service.getOrganizationForUser({ id: 'user_viewer' }, 'org_1');

    expect(result?.capabilities).toEqual({
      canUpdateProfile: false,
      canInviteMembers: false,
      assignableInvitationRoles: [],
    });
    expect(
      result?.members.every((member) => member.capabilities.assignableRoles.length === 0),
    ).toBe(true);
    expect(result?.invitations[0]?.capabilities.canRevoke).toBe(false);
  });
});

function settings(role: OrganizationSettings['role']): OrganizationSettings {
  const now = Date.now();
  return {
    id: 'org_1',
    slug: 'organization',
    name: 'Organization',
    role,
    members: [
      {
        id: 'membership_owner',
        userId: 'user_owner',
        email: 'owner@example.com',
        name: 'Owner',
        role: 'OWNER',
        createdAt: now,
      },
      {
        id: 'membership_admin',
        userId: role === 'VIEWER' ? 'other_admin' : 'user_admin',
        email: 'admin@example.com',
        name: 'Admin',
        role: 'ADMIN',
        createdAt: now,
      },
    ],
    invitations: [
      {
        id: 'invitation_1',
        organizationId: 'org_1',
        email: 'member@example.com',
        role: 'MEMBER',
        invitedByUserId: 'user_owner',
        invitedByEmail: 'owner@example.com',
        acceptedByUserId: null,
        expiresAt: now + 60_000,
        acceptedAt: null,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

function owner(): SessionUser {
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
        projects: [],
      },
    ],
  };
}
