export const MEMBERSHIP_ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;

export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

const MEMBERSHIP_ROLE_ORDER: Record<MembershipRole, number> = {
  OWNER: 100,
  ADMIN: 80,
  MEMBER: 50,
  VIEWER: 10,
};

export function parseMembershipRole(value: unknown): MembershipRole | null {
  return MEMBERSHIP_ROLES.includes(value as MembershipRole) ? (value as MembershipRole) : null;
}

export function requireMembershipRole(value: unknown): MembershipRole {
  const role = parseMembershipRole(value);
  if (!role) throw new Error(`Invalid membership role: ${String(value)}`);
  return role;
}

export function membershipRoleAtLeast(
  role: MembershipRole | null | undefined,
  minimum: MembershipRole,
): boolean {
  return role !== null && role !== undefined
    ? MEMBERSHIP_ROLE_ORDER[role] >= MEMBERSHIP_ROLE_ORDER[minimum]
    : false;
}

export function canManageMembershipRole(
  actorRole: MembershipRole,
  targetRole: MembershipRole,
): boolean {
  if (actorRole === 'OWNER') return true;
  if (actorRole === 'ADMIN') return targetRole !== 'OWNER';
  return false;
}
