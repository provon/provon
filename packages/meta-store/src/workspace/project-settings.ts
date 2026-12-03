import type { WorkspaceDb } from '../db/scopes.js';
import {
  apiKeys,
  organizationMemberships,
  projectMemberships,
  projects,
  users,
} from '../schema/tenancy.js';

import { and, asc, eq, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { createProjectMembershipId } from '@provon/tenancy/uuidv7-workspace-id';
import { requireMembershipRole } from '@provon/auth/access/roles';
import type {
  ProjectMemberRecord,
  ProjectSettings,
  ProjectSettingsStore,
  DeleteProjectInput,
  RemoveProjectMemberRoleInput,
  SetProjectMemberRoleInput,
  UpdateProjectSettingsInput,
} from '@provon/tenancy/project-settings';
import {
  sanitizeWorkspaceUrlId,
  WorkspaceUrlIdConflictError,
} from '@provon/tenancy/workspace-store';
import { normalizeRequiredText } from './mappers.js';

const actorOrganizationMemberships = alias(
  organizationMemberships,
  'actor_organization_memberships',
);
const actorProjectMemberships = alias(projectMemberships, 'actor_project_memberships');

export async function getProjectSettings(
  db: WorkspaceDb,
  input: { userId: string; projectId: string },
): Promise<ProjectSettings | null> {
  const rows = await db
    .select({
      id: projects.id,
      orgId: projects.orgId,
      slug: projects.slug,
      name: projects.name,
      description: projects.description,
      actorOrgRole: actorOrganizationMemberships.role,
      actorProjectRole: actorProjectMemberships.role,
      organizationMembershipId: organizationMemberships.id,
      memberUserId: users.id,
      memberEmail: users.email,
      memberName: users.name,
      memberOrgRole: organizationMemberships.role,
      projectMembershipId: projectMemberships.id,
      memberProjectRole: projectMemberships.role,
    })
    .from(projects)
    .innerJoin(
      actorOrganizationMemberships,
      and(
        eq(actorOrganizationMemberships.orgId, projects.orgId),
        eq(actorOrganizationMemberships.userId, input.userId),
      ),
    )
    .leftJoin(
      actorProjectMemberships,
      and(
        eq(actorProjectMemberships.projectId, projects.id),
        eq(actorProjectMemberships.userId, input.userId),
      ),
    )
    .innerJoin(organizationMemberships, eq(organizationMemberships.orgId, projects.orgId))
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .leftJoin(
      projectMemberships,
      and(eq(projectMemberships.projectId, projects.id), eq(projectMemberships.userId, users.id)),
    )
    .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)))
    .orderBy(asc(organizationMemberships.createdAt));

  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id,
    organizationId: row.orgId,
    slug: row.slug,
    name: row.name,
    description: row.description ?? '',
    role: requireMembershipRole(row.actorProjectRole ?? row.actorOrgRole),
    members: rows.map((member) => {
      const organizationRole = requireMembershipRole(member.memberOrgRole);
      const overrideRole = member.memberProjectRole
        ? requireMembershipRole(member.memberProjectRole)
        : null;
      return {
        projectMembershipId: member.projectMembershipId,
        organizationMembershipId: member.organizationMembershipId,
        userId: member.memberUserId,
        email: member.memberEmail,
        name: member.memberName,
        organizationRole,
        overrideRole,
        effectiveRole: overrideRole ?? organizationRole,
      };
    }),
  };
}

export async function updateProjectSettings(
  db: WorkspaceDb,
  input: UpdateProjectSettingsInput,
): Promise<{
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  description: string;
}> {
  const current = await db
    .select({
      id: projects.id,
      orgId: projects.orgId,
      slug: projects.slug,
      name: projects.name,
      description: projects.description,
    })
    .from(projects)
    .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)))
    .limit(1)
    .then((rows) => rows[0]);

  if (!current) throw new Error('Project not found');

  const name = normalizeRequiredText(input.name ?? current.name, 'Project name');
  const slug =
    input.slug === undefined || input.slug === null
      ? current.slug
      : sanitizeWorkspaceUrlId(input.slug);
  const description =
    typeof input.description === 'string' ? input.description.trim() : (current.description ?? '');

  try {
    await db
      .update(projects)
      .set({ slug, name, description, updatedAt: Date.now() })
      .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)));
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new WorkspaceUrlIdConflictError();
    throw error;
  }

  return {
    id: input.projectId,
    organizationId: current.orgId,
    slug,
    name,
    description,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  return /unique constraint/i.test(message) || /SQLITE_CONSTRAINT_UNIQUE/i.test(code);
}

export async function listProjectMembers(
  db: WorkspaceDb,
  projectId: string,
  organizationId?: string,
): Promise<ProjectMemberRecord[]> {
  const orgId = organizationId ?? (await getProjectOrganizationId(db, projectId));
  const rows = await db
    .select({
      organizationMembershipId: organizationMemberships.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      orgRole: organizationMemberships.role,
      projectMembershipId: projectMemberships.id,
      projectRole: projectMemberships.role,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .leftJoin(
      projectMemberships,
      and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, users.id)),
    )
    .where(eq(organizationMemberships.orgId, orgId))
    .orderBy(asc(organizationMemberships.createdAt));

  return rows.map((member) => {
    const organizationRole = requireMembershipRole(member.orgRole);
    const overrideRole = member.projectRole ? requireMembershipRole(member.projectRole) : null;
    return {
      projectMembershipId: member.projectMembershipId,
      organizationMembershipId: member.organizationMembershipId,
      userId: member.userId,
      email: member.email,
      name: member.name,
      organizationRole,
      overrideRole,
      effectiveRole: overrideRole ?? organizationRole,
    };
  });
}

export async function setProjectMemberRole(
  db: WorkspaceDb,
  input: SetProjectMemberRoleInput,
): Promise<ProjectMemberRecord> {
  const organizationId = await getProjectOrganizationId(db, input.projectId);

  const orgMembership = await db
    .select({ id: organizationMemberships.id, role: organizationMemberships.role })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.orgId, organizationId),
        eq(organizationMemberships.userId, input.userId),
      ),
    )
    .limit(1)
    .then((rows) => rows[0]);

  if (!orgMembership) throw new Error('User is not a member of this organization');

  const existing = await db
    .select({ id: projectMemberships.id })
    .from(projectMemberships)
    .where(
      and(
        eq(projectMemberships.projectId, input.projectId),
        eq(projectMemberships.userId, input.userId),
      ),
    )
    .limit(1)
    .then((rows) => rows[0]);

  const now = Date.now();

  if (existing) {
    await db
      .update(projectMemberships)
      .set({ role: input.role, updatedAt: now })
      .where(
        and(
          eq(projectMemberships.projectId, input.projectId),
          eq(projectMemberships.userId, input.userId),
        ),
      );
  } else {
    await db.insert(projectMemberships).values({
      id: createProjectMembershipId(),
      orgId: organizationId,
      projectId: input.projectId,
      userId: input.userId,
      role: input.role,
      createdAt: now,
      updatedAt: now,
    });
  }

  const member = (await listProjectMembers(db, input.projectId, organizationId)).find(
    (candidate) => candidate.userId === input.userId,
  );
  if (!member) throw new Error('Project member not found');
  return member;
}

export async function removeProjectMemberRole(
  db: WorkspaceDb,
  input: RemoveProjectMemberRoleInput,
): Promise<void> {
  await getProjectOrganizationId(db, input.projectId);

  await db
    .delete(projectMemberships)
    .where(
      and(
        eq(projectMemberships.projectId, input.projectId),
        eq(projectMemberships.userId, input.userId),
      ),
    );
}

export async function deleteProject(db: WorkspaceDb, input: DeleteProjectInput): Promise<void> {
  await getProjectOrganizationId(db, input.projectId);

  const now = Date.now();
  await db.batch([
    db
      .update(projects)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt))),
    db
      .update(apiKeys)
      .set({ revokedAt: now })
      .where(and(eq(apiKeys.projectId, input.projectId), isNull(apiKeys.revokedAt))),
  ]);
}

async function getProjectOrganizationId(db: WorkspaceDb, projectId: string): Promise<string> {
  const row = await db
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
    .then((rows) => rows[0]);

  if (!row) throw new Error('Project not found');
  return row.orgId;
}

export interface DrizzleProjectSettingsStoreOptions {
  db: WorkspaceDb;
}

export function createDrizzleProjectSettingsStore({
  db,
}: DrizzleProjectSettingsStoreOptions): ProjectSettingsStore {
  return {
    getSettings: (input) => getProjectSettings(db, input),
    updateSettings: (input) => updateProjectSettings(db, input),
    setMemberRole: (input) => setProjectMemberRole(db, input),
    removeMemberRole: (input) => removeProjectMemberRole(db, input),
    deleteProject: (input) => deleteProject(db, input),
  };
}
