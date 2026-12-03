import type { MembershipRole } from '@provon/auth/access/roles';

export const organizationKinds = ['standard', 'host'] as const;
export type OrganizationKind = (typeof organizationKinds)[number];

export interface ProjectSummary {
  id: string;
  slug: string;
  name: string;
  role: MembershipRole;
  activatedAt: number | null;
}

export interface OrganizationSummary {
  id: string;
  slug: string;
  name: string;
  kind: OrganizationKind;
  role: MembershipRole;
  projects: ProjectSummary[];
}

export interface SessionUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  canCreateOrganizations: boolean;
  organizations: OrganizationSummary[];
}

export function findOrganizationRole(
  organizations: readonly OrganizationSummary[],
  organizationId: string,
): MembershipRole | null {
  return organizations.find((organization) => organization.id === organizationId)?.role ?? null;
}

export function findProjectRole(
  organizations: readonly OrganizationSummary[],
  projectId: string,
): MembershipRole | null {
  return findProjectAccess(organizations, projectId)?.project.role ?? null;
}

export function findProjectAccess(
  organizations: readonly OrganizationSummary[],
  projectId: string,
): { organization: OrganizationSummary; project: ProjectSummary } | null {
  for (const organization of organizations) {
    for (const project of organization.projects) {
      if (project.id === projectId) return { organization, project };
    }
  }
  return null;
}

export function firstProjectAccess(
  organizations: readonly OrganizationSummary[],
): { organization: OrganizationSummary; project: ProjectSummary } | null {
  for (const organization of organizations) {
    const project = organization.projects[0];
    if (project) return { organization, project };
  }
  return null;
}
