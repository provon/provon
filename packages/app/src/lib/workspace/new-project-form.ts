import { membershipRoleAtLeast, type MembershipRole } from '@provon/auth/access/roles';

/**
 * Client-side mirror of `slugifyWorkspaceName` in `@provon/tenancy/workspace-store`,
 * which derives the stored slug on the server. The Workbench only previews the
 * destination; collisions (`-2`, `-3`…) are resolved by the server on create.
 */
export function slugifyProjectName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/['\u2019]s\b/g, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'workspace';
}

export function projectPreviewTitle(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : 'New project';
}

export function projectDestinationPreview(
  organizationName: string | null | undefined,
  name: string,
): string {
  const organization = organizationName?.trim() ?? '';
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return organization ? `Goes in ${organization}` : 'Goes in your organization';
  }
  const slug = slugifyProjectName(trimmed);
  return organization ? `Creates ${organization} / ${slug}` : `Creates ${slug}`;
}

/** Organizations whose membership role admits `organization:projects:create`. */
export function organizationsForNewProject<T extends { role?: MembershipRole | null }>(
  organizations: readonly T[],
): T[] {
  return organizations.filter((organization) => membershipRoleAtLeast(organization.role, 'MEMBER'));
}
