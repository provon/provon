import type { MembershipRole } from '@provon/auth/access/roles';

/** Write-time membership capacity denial, independent of commercial plans. */
export class OrganizationMemberLimitError extends Error {
  constructor(readonly limit: number) {
    super(
      `Organization member limit reached (${limit}). Remove a member or increase the member limit.`,
    );
    this.name = 'OrganizationMemberLimitError';
  }
}

export interface OrganizationMemberRecord {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: MembershipRole;
  createdAt: number;
}

export interface OrganizationInvitationRecord {
  id: string;
  organizationId: string;
  email: string;
  role: MembershipRole;
  invitedByUserId: string | null;
  invitedByEmail: string | null;
  acceptedByUserId: string | null;
  expiresAt: number;
  acceptedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface OrganizationSettings {
  id: string;
  slug: string;
  name: string;
  role: MembershipRole;
  members: OrganizationMemberRecord[];
  invitations: OrganizationInvitationRecord[];
}

export interface UpdateOrganizationSettingsInput {
  organizationId: string;
  slug?: string | null;
  name?: string | null;
}

export interface CreateOrganizationInvitationInput {
  id: string;
  organizationId: string;
  email: string;
  role: MembershipRole;
  tokenHash: string;
  inviterUserId: string;
  expiresAt: number;
  now: number;
  /** Neutral cap supplied by the host; absent/null means unlimited. */
  maxMembers?: number | null;
}

export interface RevokeOrganizationInvitationInput {
  organizationId: string;
  invitationId: string;
  now: number;
}

export interface AcceptOrganizationInvitationInput {
  tokenHash: string;
  userId: string;
  now: number;
  maxMembers?: number | null;
}

export interface UpdateOrganizationMemberRoleInput {
  organizationId: string;
  memberId: string;
  role: MembershipRole;
  now: number;
}

export interface RemoveOrganizationMemberInput {
  organizationId: string;
  memberId: string;
}

export interface OrganizationSettingsStore {
  getSettings(input: {
    userId: string;
    organizationId: string;
  }): Promise<OrganizationSettings | null>;
  updateSettings(
    input: UpdateOrganizationSettingsInput,
  ): Promise<{ id: string; slug: string; name: string }>;
  getInvitationByTokenHash(tokenHash: string): Promise<OrganizationInvitationRecord | null>;
  createInvitation(input: CreateOrganizationInvitationInput): Promise<OrganizationInvitationRecord>;
  revokeInvitation(input: RevokeOrganizationInvitationInput): Promise<void>;
  acceptInvitation(
    input: AcceptOrganizationInvitationInput,
  ): Promise<{ organizationId: string; role: MembershipRole }>;
  updateMemberRole(input: UpdateOrganizationMemberRoleInput): Promise<OrganizationMemberRecord>;
  removeMember(input: RemoveOrganizationMemberInput): Promise<void>;
}
