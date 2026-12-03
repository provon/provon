import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { createOrganizationMembershipId } from '@provon/tenancy/uuidv7-workspace-id';
import { requireMembershipRole, type MembershipRole } from '@provon/auth/access/roles';
import { OrganizationMemberLimitError } from '@provon/tenancy/organization-settings';
import type {
  AcceptOrganizationInvitationInput,
  CreateOrganizationInvitationInput,
  OrganizationInvitationRecord,
  OrganizationMemberRecord,
  OrganizationSettings,
  OrganizationSettingsStore,
  RemoveOrganizationMemberInput,
  RevokeOrganizationInvitationInput,
  UpdateOrganizationMemberRoleInput,
  UpdateOrganizationSettingsInput,
} from '@provon/tenancy/organization-settings';
import {
  sanitizeWorkspaceUrlId,
  WorkspaceUrlIdConflictError,
} from '@provon/tenancy/workspace-store';
import { normalizeRequiredText } from './mappers.js';

const LAST_OWNER_ERROR_MESSAGE = 'Cannot remove or demote the last owner of an organization';

// Keep the "each organization has at least one OWNER" invariant inside the
// mutating statement. A separate COUNT(*) before UPDATE/DELETE is only a stale
// read under concurrent owner removals.
const LAST_OWNER_WRITE_GUARD_SQL = `
  (
    role <> 'OWNER'
    OR (
      SELECT COUNT(*)
      FROM organization_memberships
      WHERE org_id = ? AND role = 'OWNER'
    ) > 1
  )
`;

export async function getOrganizationSettings(
  db: SqlExecutor,
  input: { userId: string; organizationId: string },
): Promise<OrganizationSettings | null> {
  const org = await db.execute({
    sql: `
      SELECT o.id, o.slug, o.name, om.role
      FROM organizations o
      INNER JOIN organization_memberships om ON om.org_id = o.id AND om.user_id = ?
      WHERE o.id = ? AND o.deleted_at IS NULL
      LIMIT 1
    `,
    args: [input.userId, input.organizationId],
  });
  const row = org.rows[0];
  if (!row) return null;

  const [members, invitations] = await Promise.all([
    listOrganizationMembers(db, input.organizationId),
    listOrganizationInvitations(db, input.organizationId),
  ]);

  return {
    id: String(row['id']),
    slug: String(row['slug']),
    name: String(row['name']),
    role: requireMembershipRole(row['role']),
    members,
    invitations,
  };
}

export async function updateOrganizationSettings(
  db: SqlExecutor,
  input: UpdateOrganizationSettingsInput,
): Promise<{ id: string; slug: string; name: string }> {
  const current = await db.execute({
    sql: `
      SELECT o.id, o.slug, o.name
      FROM organizations o
      WHERE o.id = ? AND o.deleted_at IS NULL
      LIMIT 1
    `,
    args: [input.organizationId],
  });
  const row = current.rows[0];
  if (!row) throw new Error('Organization not found');

  const name = normalizeRequiredText(input.name ?? row['name'], 'Organization name');
  const slug =
    input.slug === undefined || input.slug === null
      ? String(row['slug'])
      : sanitizeWorkspaceUrlId(input.slug);

  try {
    await db.execute({
      sql: 'UPDATE organizations SET slug = ?, name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      args: [slug, name, Date.now(), input.organizationId],
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new WorkspaceUrlIdConflictError();
    throw error;
  }

  return { id: input.organizationId, slug, name };
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  return /unique constraint/i.test(message) || /SQLITE_CONSTRAINT_UNIQUE/i.test(code);
}

export async function listOrganizationMembers(
  db: SqlExecutor,
  organizationId: string,
): Promise<OrganizationMemberRecord[]> {
  const members = await db.execute({
    sql: `
      SELECT om.id, om.user_id, om.role, om.created_at, u.email, u.name
      FROM organization_memberships om
      INNER JOIN users u ON u.id = om.user_id
      WHERE om.org_id = ?
      ORDER BY om.created_at ASC
    `,
    args: [organizationId],
  });

  return members.rows.map((member) => ({
    id: String(member['id']),
    userId: String(member['user_id']),
    email: String(member['email']),
    name: member['name'] ? String(member['name']) : null,
    role: requireMembershipRole(member['role']),
    createdAt: Number(member['created_at']),
  }));
}

export async function listOrganizationInvitations(
  db: SqlExecutor,
  organizationId: string,
): Promise<OrganizationInvitationRecord[]> {
  const invitations = await db.execute({
    sql: `
      SELECT oi.*, inviter.email AS invited_by_email
      FROM organization_invitations oi
      LEFT JOIN users inviter ON inviter.id = oi.invited_by_user_id
      WHERE oi.org_id = ?
      ORDER BY oi.created_at DESC
    `,
    args: [organizationId],
  });

  return invitations.rows.map(mapInvitationRow);
}

export async function createOrganizationInvitation(
  db: SqlExecutor,
  input: CreateOrganizationInvitationInput,
): Promise<OrganizationInvitationRecord> {
  const email = normalizeEmail(input.email);
  const role = requireMembershipRole(input.role);

  const existingUser = await db.execute({
    sql: 'SELECT id FROM users WHERE lower(email) = lower(?) LIMIT 1',
    args: [email],
  });
  const existingUserId = existingUser.rows[0]?.['id'];
  if (existingUserId) {
    const existingMembership = await db.execute({
      sql: 'SELECT id FROM organization_memberships WHERE org_id = ? AND user_id = ? LIMIT 1',
      args: [input.organizationId, String(existingUserId)],
    });
    if (existingMembership.rows[0])
      throw new Error('User is already a member of this organization');
  }

  await assertOrganizationMemberCapacity(db, input.organizationId, input.maxMembers);
  await db.batch(
    [
      {
        sql: `
          UPDATE organization_invitations
          SET revoked_at = ?, updated_at = ?
          WHERE org_id = ? AND lower(email) = lower(?)
            AND accepted_at IS NULL AND revoked_at IS NULL
        `,
        args: [input.now, input.now, input.organizationId, email],
      },
      {
        sql: `
          INSERT INTO organization_invitations (
            id, org_id, email, role, token_hash, invited_by_user_id, accepted_by_user_id,
            expires_at, accepted_at, revoked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?)
        `,
        args: [
          input.id,
          input.organizationId,
          email,
          role,
          input.tokenHash,
          input.inviterUserId,
          input.expiresAt,
          input.now,
          input.now,
        ],
      },
    ],
    'write',
  );

  const invitation = await getOrganizationInvitationById(db, input.id);
  if (!invitation) throw new Error('Invitation not found');
  return invitation;
}

export async function revokeOrganizationInvitation(
  db: SqlExecutor,
  input: RevokeOrganizationInvitationInput,
): Promise<void> {
  const result = await db.execute({
    sql: `
      UPDATE organization_invitations
      SET revoked_at = ?, updated_at = ?
      WHERE id = ? AND org_id = ?
        AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?
    `,
    args: [input.now, input.now, input.invitationId, input.organizationId, input.now],
  });
  if ((result.rowsAffected ?? 0) > 0) return;
  await throwInvitationClaimError(db, {
    invitationId: input.invitationId,
    organizationId: input.organizationId,
    now: input.now,
  });
}

export async function acceptOrganizationInvitation(
  db: SqlExecutor,
  input: AcceptOrganizationInvitationInput,
): Promise<{ organizationId: string; role: MembershipRole }> {
  const invitationResult = await db.execute({
    sql: `
      SELECT id, org_id, email, role, expires_at, accepted_at, revoked_at
      FROM organization_invitations
      WHERE token_hash = ?
      LIMIT 1
    `,
    args: [input.tokenHash],
  });
  const invitation = invitationResult.rows[0];
  if (!invitation) throw new Error('Invitation not found');
  if (invitation['accepted_at']) throw new Error('Invitation has already been accepted');
  if (invitation['revoked_at']) throw new Error('Invitation has been revoked');
  if (Number(invitation['expires_at']) < input.now) throw new Error('Invitation has expired');

  const organizationId = String(invitation['org_id']);
  const invitationId = String(invitation['id']);
  const role = requireMembershipRole(invitation['role']);
  // Membership ids are minted by the tenancy domain; this persistence layer only stores them.

  const membershipId = createOrganizationMembershipId();
  if (
    input.maxMembers != null &&
    (!Number.isSafeInteger(input.maxMembers) || input.maxMembers < 1)
  ) {
    throw new RangeError('Invalid organization member limit');
  }
  // Claim and membership insert share a write transaction. The claim checks the
  // current row count, so concurrent acceptances cannot oversubscribe a last seat
  // and a capacity denial never consumes the invitation.
  const results = await db.batch(
    [
      {
        sql: `
          UPDATE organization_invitations
          SET accepted_by_user_id = ?, accepted_at = ?, updated_at = ?
          WHERE id = ? AND token_hash = ?
            AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at >= ?
            AND (
              ? IS NULL
              OR EXISTS (
                SELECT 1 FROM organization_memberships WHERE org_id = organization_invitations.org_id AND user_id = ?
              )
              OR (SELECT COUNT(*) FROM organization_memberships WHERE org_id = organization_invitations.org_id) < ?
            )
        `,
        args: [
          input.userId,
          input.now,
          input.now,
          invitationId,
          input.tokenHash,
          input.now,
          input.maxMembers ?? null,
          input.userId,
          input.maxMembers ?? null,
        ],
      },
      {
        sql: `
          INSERT INTO organization_memberships
            (id, org_id, user_id, role, created_at, updated_at)
          SELECT ?, oi.org_id, ?, oi.role, ?, ?
          FROM organization_invitations oi
          WHERE oi.id = ? AND oi.accepted_by_user_id = ? AND oi.accepted_at = ?
            AND changes() = 1
            AND NOT EXISTS (
              SELECT 1
              FROM organization_memberships om
              WHERE om.org_id = oi.org_id AND om.user_id = ?
            )
        `,
        args: [
          membershipId,
          input.userId,
          input.now,
          input.now,
          invitationId,
          input.userId,
          input.now,
          input.userId,
        ],
      },
    ],
    'write',
  );
  if ((results[0]?.rowsAffected ?? 0) === 0) {
    await throwInvitationClaimError(db, {
      invitationId,
      organizationId,
      now: input.now,
      maxMembers: input.maxMembers,
    });
  }

  return {
    organizationId,
    role,
  };
}

export async function updateOrganizationMemberRole(
  db: SqlExecutor,
  input: UpdateOrganizationMemberRoleInput,
): Promise<OrganizationMemberRecord> {
  const member = await getOrganizationMemberById(db, input.organizationId, input.memberId);
  if (!member) throw new Error('Organization member not found');

  const role = requireMembershipRole(input.role);
  const update = await db.execute({
    sql:
      role === 'OWNER'
        ? 'UPDATE organization_memberships SET role = ?, updated_at = ? WHERE id = ? AND org_id = ?'
        : `UPDATE organization_memberships
           SET role = ?, updated_at = ?
           WHERE id = ? AND org_id = ? AND ${LAST_OWNER_WRITE_GUARD_SQL}`,
    args:
      role === 'OWNER'
        ? [role, input.now, input.memberId, input.organizationId]
        : [role, input.now, input.memberId, input.organizationId, input.organizationId],
  });
  await assertMemberMutationApplied(db, input.organizationId, input.memberId, update);

  const updated = await getOrganizationMemberById(db, input.organizationId, input.memberId);
  if (!updated) throw new Error('Organization member not found');
  return updated;
}

export async function removeOrganizationMember(
  db: SqlExecutor,
  input: RemoveOrganizationMemberInput,
): Promise<void> {
  const member = await getOrganizationMemberById(db, input.organizationId, input.memberId);
  if (!member) throw new Error('Organization member not found');

  const deleted = await db.execute({
    sql: `DELETE FROM organization_memberships
          WHERE id = ? AND org_id = ? AND ${LAST_OWNER_WRITE_GUARD_SQL}`,
    args: [input.memberId, input.organizationId, input.organizationId],
  });
  await assertMemberMutationApplied(db, input.organizationId, input.memberId, deleted);
}

async function getOrganizationInvitationById(
  db: SqlExecutor,
  invitationId: string,
): Promise<OrganizationInvitationRecord | null> {
  const res = await db.execute({
    sql: `
      SELECT oi.*, inviter.email AS invited_by_email
      FROM organization_invitations oi
      LEFT JOIN users inviter ON inviter.id = oi.invited_by_user_id
      WHERE oi.id = ?
      LIMIT 1
    `,
    args: [invitationId],
  });
  const row = res.rows[0];
  return row ? mapInvitationRow(row) : null;
}

async function getOrganizationMemberById(
  db: SqlExecutor,
  organizationId: string,
  memberId: string,
): Promise<OrganizationMemberRecord | null> {
  const res = await db.execute({
    sql: `
      SELECT om.id, om.user_id, om.role, om.created_at, u.email, u.name
      FROM organization_memberships om
      INNER JOIN users u ON u.id = om.user_id
      WHERE om.org_id = ? AND om.id = ?
      LIMIT 1
    `,
    args: [organizationId, memberId],
  });
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: String(row['id']),
    userId: String(row['user_id']),
    email: String(row['email']),
    name: row['name'] ? String(row['name']) : null,
    role: requireMembershipRole(row['role']),
    createdAt: Number(row['created_at']),
  };
}

async function assertMemberMutationApplied(
  db: SqlExecutor,
  organizationId: string,
  memberId: string,
  result: { rowsAffected?: number },
): Promise<void> {
  if ((result.rowsAffected ?? 0) > 0) return;

  const member = await getOrganizationMemberById(db, organizationId, memberId);
  if (!member) throw new Error('Organization member not found');
  if (member.role === 'OWNER') throw new Error(LAST_OWNER_ERROR_MESSAGE);
  throw new Error('Organization member update conflicted with another request');
}

async function throwInvitationClaimError(
  db: SqlExecutor,
  input: { invitationId: string; organizationId: string; now: number; maxMembers?: number | null },
): Promise<never> {
  const invitation = await getOrganizationInvitationById(db, input.invitationId);
  if (!invitation || invitation.organizationId !== input.organizationId) {
    throw new Error('Invitation not found');
  }
  if (invitation.acceptedAt !== null) throw new Error('Invitation has already been accepted');
  if (invitation.revokedAt !== null) throw new Error('Invitation has been revoked');
  if (invitation.expiresAt < input.now) throw new Error('Invitation has expired');
  await assertOrganizationMemberCapacity(db, input.organizationId, input.maxMembers);
  throw new Error('Invitation update conflicted with another request');
}

async function assertOrganizationMemberCapacity(
  db: SqlExecutor,
  organizationId: string,
  maxMembers: number | null | undefined,
): Promise<void> {
  if (maxMembers == null) return;
  if (!Number.isSafeInteger(maxMembers) || maxMembers < 1)
    throw new RangeError('Invalid organization member limit');
  const result = await db.execute({
    sql: 'SELECT COUNT(*) AS count FROM organization_memberships WHERE org_id = ?',
    args: [organizationId],
  });
  if (Number(result.rows[0]?.['count'] ?? 0) >= maxMembers)
    throw new OrganizationMemberLimitError(maxMembers);
}

function mapInvitationRow(row: Record<string, unknown>): OrganizationInvitationRecord {
  return {
    id: String(row['id']),
    organizationId: String(row['org_id']),
    email: String(row['email']),
    role: requireMembershipRole(row['role']),
    invitedByUserId: row['invited_by_user_id'] ? String(row['invited_by_user_id']) : null,
    invitedByEmail: row['invited_by_email'] ? String(row['invited_by_email']) : null,
    acceptedByUserId: row['accepted_by_user_id'] ? String(row['accepted_by_user_id']) : null,
    expiresAt: Number(row['expires_at']),
    acceptedAt: row['accepted_at'] ? Number(row['accepted_at']) : null,
    revokedAt: row['revoked_at'] ? Number(row['revoked_at']) : null,
    createdAt: Number(row['created_at']),
    updatedAt: Number(row['updated_at']),
  };
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new Error('A valid email is required');
  const email = value.trim().toLowerCase();
  if (!email || !email.includes('@')) throw new Error('A valid email is required');
  return email;
}

export interface DrizzleOrganizationSettingsStoreOptions {
  db: SqlExecutor;
}

export function createDrizzleOrganizationSettingsStore({
  db,
}: DrizzleOrganizationSettingsStoreOptions): OrganizationSettingsStore {
  return {
    getSettings: (input) => getOrganizationSettings(db, input),
    updateSettings: (input) => updateOrganizationSettings(db, input),
    getInvitationByTokenHash: async (tokenHash) => {
      const result = await db.execute({
        sql: `SELECT oi.*, inviter.email AS invited_by_email
          FROM organization_invitations oi LEFT JOIN users inviter ON inviter.id = oi.invited_by_user_id
          WHERE oi.token_hash = ? LIMIT 1`,
        args: [tokenHash],
      });
      return result.rows[0] ? mapInvitationRow(result.rows[0]) : null;
    },
    createInvitation: (input) => createOrganizationInvitation(db, input),
    revokeInvitation: (input) => revokeOrganizationInvitation(db, input),
    acceptInvitation: (input) => acceptOrganizationInvitation(db, input),
    updateMemberRole: (input) => updateOrganizationMemberRole(db, input),
    removeMember: (input) => removeOrganizationMember(db, input),
  };
}
