/**
 * Deterministic derived membership identifiers: a stable (parent entity, user)
 * pair always yields the same id for seed data and idempotent writes. New
 * runtime memberships are minted by the random constructors in
 * `uuidv7-workspace-id.ts`.
 *
 * The body is a fixed-width 13-character base36 FNV-1a 64 digest from
 * `fnv1a-64`. The part list is JSON-encoded before hashing so part boundaries
 * stay unforgeable and the same pair always reproduces the same id.
 *
 * Part order defines the identity scope: organization memberships use
 * [organizationId, userId] and project memberships use [projectId, userId].
 */
import { fnv1a64BigInt } from 'fnv1a-64';

/** Build a prefix plus a 13-character base36 digest from the ordered parts. */
function composeDerivedMembershipId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}

/** Derived organization membership ID with scope parts [organizationId, userId]. */
export function hashOrganizationMembershipId(organizationId: string, userId: string): string {
  return composeDerivedMembershipId('tnom', [organizationId, userId]);
}

/** Derived project membership ID with scope parts [projectId, userId]. */
export function hashProjectMembershipId(projectId: string, userId: string): string {
  return composeDerivedMembershipId('tnpm', [projectId, userId]);
}
