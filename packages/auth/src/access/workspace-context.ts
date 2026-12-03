import type { MembershipRole } from './roles.js';

export interface ProjectAccessContext {
  id: string;
  role: MembershipRole;
}

export interface OrganizationAccessContext {
  id: string;
  role: MembershipRole;
  projects: readonly ProjectAccessContext[];
}

export interface WorkspaceAccessContext {
  canCreateOrganizations: boolean;
  organizations: readonly OrganizationAccessContext[];
}
