/**
 * Random workspace identifiers: a fixed four-letter business prefix plus a
 * hyphen-free UUIDv7 hex body rendered by the `uuid` package.
 *
 * The tenancy domain owns the workspace entity prefixes and exposes only
 * explicit business constructors. No generic prefix-composition helper leaks
 * out, so the persistence or routing layers cannot assemble prefixes on their
 * own. Production callers omit the options; tests pass uuid `Version7Options`
 * (`msecs` + `random`) to reproduce a body.
 */
import { v7, type Version7Options } from 'uuid';

/** Central table of workspace entity ID prefixes. */
const WORKSPACE_ID_PREFIX = {
  organization: 'tnor',
  project: 'tnpj',
  organizationMembership: 'tnom',
  projectMembership: 'tnpm',
  organizationInvitation: 'tniv',
} as const;

/** Build a prefix plus a 32-character hyphen-free v7 hex body. */
function mintPrefixed(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}

/** Organization ID with the `tnor` prefix. */
export function createOrganizationId(options?: Version7Options): string {
  return mintPrefixed(WORKSPACE_ID_PREFIX.organization, options);
}

/** Project ID with the `tnpj` prefix. */
export function createProjectId(options?: Version7Options): string {
  return mintPrefixed(WORKSPACE_ID_PREFIX.project, options);
}

/** Organization membership ID with the `tnom` prefix. */
export function createOrganizationMembershipId(options?: Version7Options): string {
  return mintPrefixed(WORKSPACE_ID_PREFIX.organizationMembership, options);
}

/** Project membership ID with the `tnpm` prefix. */
export function createProjectMembershipId(options?: Version7Options): string {
  return mintPrefixed(WORKSPACE_ID_PREFIX.projectMembership, options);
}

/** Organization invitation ID with the `tniv` prefix. */
export function createOrganizationInvitationId(options?: Version7Options): string {
  return mintPrefixed(WORKSPACE_ID_PREFIX.organizationInvitation, options);
}
