import { ForbiddenError } from '@provon/auth/resolver';
import type { AuthEmailDeliveryAdapter } from '@provon/auth/email-tokens/delivery';
import { hasPermission } from '@provon/auth/access/permissions';
import {
  MEMBERSHIP_ROLES,
  canManageMembershipRole,
  membershipRoleAtLeast,
  type MembershipRole,
} from '@provon/auth/access/roles';
import { randomBase64Url } from '@provon/auth/crypto/material';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import { organizationInvitationPath } from '@provon/auth/paths';
import {
  OrganizationMemberLimitError,
  type OrganizationSettingsStore,
} from '@provon/tenancy/organization-settings';
import type { OperationPolicy } from '../session/operation-policy.js';
import { findOrganizationRole, type SessionUser } from '@provon/tenancy/session-user';
import { createOrganizationInvitationId } from '@provon/tenancy/uuidv7-workspace-id';
import { actionEmailHtml } from '../email/templates.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface OrganizationManagementServiceOptions {
  organizationSettingsStore: OrganizationSettingsStore;
  appUrl?: string;
  emailDelivery?: AuthEmailDeliveryAdapter;
  operationPolicy?: OperationPolicy;
}

export class OrganizationManagementService {
  private readonly organizationSettingsStore: OrganizationSettingsStore;
  private readonly appUrl?: string;
  private readonly emailDelivery?: AuthEmailDeliveryAdapter;
  private readonly operationPolicy?: OperationPolicy;

  constructor(options: OrganizationManagementServiceOptions) {
    this.organizationSettingsStore = options.organizationSettingsStore;
    this.appUrl = options.appUrl;
    this.emailDelivery = options.emailDelivery;
    this.operationPolicy = options.operationPolicy;
  }

  async getOrganizationForUser(user: Pick<SessionUser, 'id'>, organizationId: string) {
    const settings = await this.organizationSettingsStore.getSettings({
      userId: user.id,
      organizationId,
    });
    if (!settings) return null;

    const canWriteMembers = hasPermission(settings.role, 'organization:members:write');
    const assignableInvitationRoles = canWriteMembers
      ? MEMBERSHIP_ROLES.filter((role) => canManageMembershipRole(settings.role, role))
      : [];
    const ownerCount = settings.members.filter((member) => member.role === 'OWNER').length;
    const memberLimit =
      await this.operationPolicy?.resolveOrganizationMemberLimit?.(organizationId);
    const atMemberLimit = memberLimit != null && settings.members.length >= memberLimit;

    return {
      ...settings,
      ...(memberLimit !== undefined ? { memberLimit } : {}),
      members: settings.members.map((member) => {
        const isCurrentUser = member.userId === user.id;
        const canManageMember =
          canWriteMembers && canManageMembershipRole(settings.role, member.role);
        const isLastOwner = member.role === 'OWNER' && ownerCount === 1;
        return {
          ...member,
          isCurrentUser,
          capabilities: {
            assignableRoles: canManageMember
              ? MEMBERSHIP_ROLES.filter(
                  (role) =>
                    canManageMembershipRole(settings.role, role) &&
                    (!isLastOwner || role === 'OWNER'),
                )
              : [],
            canRemove: !isLastOwner && (isCurrentUser || canManageMember),
          },
        };
      }),
      invitations: settings.invitations.map((invitation) => ({
        ...invitation,
        capabilities: {
          canRevoke:
            canWriteMembers &&
            canManageMembershipRole(settings.role, invitation.role) &&
            !invitation.acceptedAt &&
            !invitation.revokedAt &&
            invitation.expiresAt > Date.now(),
        },
      })),
      capabilities: {
        canUpdateProfile: hasPermission(settings.role, 'organization:update'),
        canInviteMembers: assignableInvitationRoles.length > 0 && !atMemberLimit,
        assignableInvitationRoles,
      },
    };
  }

  async updateOrganizationForUser(
    user: SessionUser,
    organizationId: string,
    input: { slug?: string | null; name?: string | null },
  ) {
    const role = findOrganizationRole(user.organizations, organizationId);
    if (!role || !hasPermission(role, 'organization:update')) throw new ForbiddenError('Forbidden');
    return this.organizationSettingsStore.updateSettings({ organizationId, ...input });
  }

  async createOrganizationInvitationForUser(
    user: SessionUser,
    organizationId: string,
    input: { email: string; role: MembershipRole },
  ) {
    const role = findOrganizationRole(user.organizations, organizationId);
    if (
      !role ||
      !hasPermission(role, 'organization:members:write') ||
      !canManageMembershipRole(role, input.role)
    ) {
      throw new ForbiddenError('Forbidden');
    }
    const maxMembers = await this.operationPolicy?.resolveOrganizationMemberLimit?.(organizationId);
    if (maxMembers != null) {
      const settings = await this.requireSettings(user, organizationId);
      if (settings.members.length >= maxMembers) throw new OrganizationMemberLimitError(maxMembers);
    }
    const token = randomBase64Url(32);
    const now = Date.now();
    const invitation = await this.organizationSettingsStore.createInvitation({
      id: createOrganizationInvitationId(),
      organizationId,
      email: input.email,
      role: input.role,
      tokenHash: await sha256Base64Url(token),
      inviterUserId: user.id,
      maxMembers,
      expiresAt: now + INVITATION_TTL_MS,
      now,
    });

    await this.sendInvitationEmail({
      to: invitation.email,
      inviterName: user.name ?? user.email,
      token,
    });

    return invitation;
  }

  async updateOrganizationMemberRoleForUser(
    user: SessionUser,
    organizationId: string,
    input: { memberId: string; role: MembershipRole },
  ) {
    const settings = await this.requireSettings(user, organizationId);
    const member = settings.members.find((candidate) => candidate.id === input.memberId);
    if (
      !member ||
      !membershipRoleAtLeast(settings.role, 'ADMIN') ||
      !canManageMembershipRole(settings.role, member.role) ||
      !canManageMembershipRole(settings.role, input.role)
    ) {
      throw new ForbiddenError('Forbidden');
    }
    return this.organizationSettingsStore.updateMemberRole({
      organizationId,
      memberId: input.memberId,
      role: input.role,
      now: Date.now(),
    });
  }

  async removeOrganizationMemberForUser(
    user: SessionUser,
    organizationId: string,
    input: { memberId: string },
  ) {
    const settings = await this.requireSettings(user, organizationId);
    const member = settings.members.find((candidate) => candidate.id === input.memberId);
    const isSelf = member?.userId === user.id;
    if (
      !member ||
      (!isSelf &&
        (!membershipRoleAtLeast(settings.role, 'ADMIN') ||
          !canManageMembershipRole(settings.role, member.role)))
    ) {
      throw new ForbiddenError('Forbidden');
    }
    return this.organizationSettingsStore.removeMember({
      organizationId,
      memberId: input.memberId,
    });
  }

  async revokeOrganizationInvitationForUser(
    user: SessionUser,
    organizationId: string,
    input: { invitationId: string },
  ) {
    const settings = await this.requireSettings(user, organizationId);
    const invitation = settings.invitations.find(
      (candidate) => candidate.id === input.invitationId,
    );
    if (
      !invitation ||
      !membershipRoleAtLeast(settings.role, 'ADMIN') ||
      !canManageMembershipRole(settings.role, invitation.role)
    ) {
      throw new ForbiddenError('Forbidden');
    }
    return this.organizationSettingsStore.revokeInvitation({
      organizationId,
      invitationId: input.invitationId,
      now: Date.now(),
    });
  }

  async acceptOrganizationInvitation(user: Pick<SessionUser, 'id'>, token: string) {
    const tokenHash = await sha256Base64Url(token);
    const invitation = await this.organizationSettingsStore.getInvitationByTokenHash(tokenHash);
    if (!invitation) throw new Error('Invitation not found');
    const maxMembers = await this.operationPolicy?.resolveOrganizationMemberLimit?.(
      invitation.organizationId,
    );
    return this.organizationSettingsStore.acceptInvitation({
      tokenHash,
      userId: user.id,
      now: Date.now(),
      maxMembers,
    });
  }

  private async sendInvitationEmail(input: {
    to: string;
    inviterName: string;
    token: string;
  }): Promise<void> {
    if (!this.emailDelivery) return;

    const url = this.invitationUrl(input.token);
    const subject = '[Provon] You have been invited to join a workspace';
    const text = `${input.inviterName} invited you to join their Provon workspace. Accept the invitation by opening this link within 7 days: ${url}`;

    await this.emailDelivery.deliver({
      to: input.to,
      subject,
      text,
      html: actionEmailHtml({
        purpose: 'organization_invitation',
        heading: 'Join your team on Provon',
        body: `${input.inviterName} invited you to join their Provon workspace.`,
        action: 'Accept invitation',
        url,
        expires: 'This link expires in 7 days.',
        appUrl: this.appUrl ?? 'http://localhost:3000',
      }),
      url,
    });
  }

  private invitationUrl(token: string): string {
    const path = organizationInvitationPath(token);
    return this.appUrl ? `${this.appUrl.replace(/\/+$/, '')}${path}` : path;
  }

  private async requireSettings(user: SessionUser, organizationId: string) {
    const settings = await this.organizationSettingsStore.getSettings({
      userId: user.id,
      organizationId,
    });
    if (!settings) throw new ForbiddenError('Forbidden');
    return settings;
  }
}
