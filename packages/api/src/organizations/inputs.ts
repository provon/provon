import type { MembershipRole } from '@provon/auth/access/roles';
import {
  optionalNullableStringField,
  requiredStringField,
  roleField,
} from '../session/request-parsing.js';

export function organizationUpdateInput(body: Record<string, unknown>): {
  slug?: string | null;
  name?: string | null;
} {
  const input: { slug?: string | null; name?: string | null } = {};
  const slug = optionalNullableStringField(body, 'slug');
  if (slug !== undefined) input.slug = slug;
  const name = optionalNullableStringField(body, 'name');
  if (name !== undefined) input.name = name;
  return input;
}

export function organizationInvitationInput(body: Record<string, unknown>): {
  email: string;
  role: MembershipRole;
} {
  return {
    email: requiredStringField(body, 'email'),
    role: roleField(body, 'role'),
  };
}

export function organizationMemberRoleInput(body: Record<string, unknown>): MembershipRole {
  return roleField(body, 'role');
}
