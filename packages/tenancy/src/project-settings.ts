import type { MembershipRole } from '@provon/auth/access/roles';

export interface ProjectMemberRecord {
  projectMembershipId: string | null;
  organizationMembershipId: string;
  userId: string;
  email: string;
  name: string | null;
  organizationRole: MembershipRole;
  overrideRole: MembershipRole | null;
  effectiveRole: MembershipRole;
}

export interface ProjectSettings {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  description: string;
  role: MembershipRole;
  members: ProjectMemberRecord[];
}

export interface UpdateProjectSettingsInput {
  projectId: string;
  slug?: string | null;
  name?: string | null;
  description?: string | null;
}

export interface SetProjectMemberRoleInput {
  projectId: string;
  userId: string;
  role: MembershipRole;
}

export interface RemoveProjectMemberRoleInput {
  projectId: string;
  userId: string;
}

export interface DeleteProjectInput {
  projectId: string;
}

export interface ProjectSettingsStore {
  getSettings(input: { userId: string; projectId: string }): Promise<ProjectSettings | null>;
  updateSettings(input: UpdateProjectSettingsInput): Promise<{
    id: string;
    organizationId: string;
    slug: string;
    name: string;
    description: string;
  }>;
  setMemberRole(input: SetProjectMemberRoleInput): Promise<ProjectMemberRecord>;
  removeMemberRole(input: RemoveProjectMemberRoleInput): Promise<void>;
  deleteProject(input: DeleteProjectInput): Promise<void>;
}
