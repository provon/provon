import type { WorkspaceDb } from '../db/scopes.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { requireMembershipRole } from '@provon/auth/access/roles';
import type { OrganizationSummary } from '@provon/tenancy/session-user';
import type { OrganizationKind } from '@provon/tenancy/workspace-store';
import {
  organizationMemberships,
  organizations,
  projectMemberships,
  projects,
  users,
} from '../schema/tenancy.js';

export interface WorkspaceSessionState {
  sessionValidAfter: number;
  name: string | null;
  email: string;
  image: string | null;
  organizations: OrganizationSummary[];
}

export async function loadWorkspaceSessionStateForUser(
  db: WorkspaceDb,
  userId: string,
): Promise<WorkspaceSessionState | null> {
  const rows = await db
    .select({
      sessionValidAfter: users.sessionValidAfter,
      name: users.name,
      email: users.email,
      image: users.image,
      organizationId: organizations.id,
      organizationSlug: organizations.slug,
      organizationName: organizations.name,
      organizationKind: organizations.kind,
      organizationRole: organizationMemberships.role,
      projectId: projects.id,
      projectSlug: projects.slug,
      projectName: projects.name,
      projectRole: projectMemberships.role,
      projectActivatedAt: projects.activatedAt,
    })
    .from(users)
    .leftJoin(organizationMemberships, eq(organizationMemberships.userId, users.id))
    .leftJoin(
      organizations,
      and(eq(organizations.id, organizationMemberships.orgId), isNull(organizations.deletedAt)),
    )
    .leftJoin(projects, and(eq(projects.orgId, organizations.id), isNull(projects.deletedAt)))
    .leftJoin(
      projectMemberships,
      and(eq(projectMemberships.projectId, projects.id), eq(projectMemberships.userId, users.id)),
    )
    .where(eq(users.id, userId))
    .orderBy(
      asc(organizations.createdAt),
      asc(organizations.name),
      asc(projects.createdAt),
      asc(projects.name),
    );

  const first = rows[0];
  if (!first) return null;

  const summaries: OrganizationSummary[] = [];
  const organizationsById = new Map<string, OrganizationSummary>();
  for (const row of rows) {
    if (
      !row.organizationId ||
      !row.organizationSlug ||
      !row.organizationName ||
      !row.organizationRole
    ) {
      continue;
    }

    let organization = organizationsById.get(row.organizationId);
    if (!organization) {
      organization = organizationSummary({
        organizationId: row.organizationId,
        organizationSlug: row.organizationSlug,
        organizationName: row.organizationName,
        organizationKind: row.organizationKind,
        organizationRole: row.organizationRole,
      });
      organizationsById.set(row.organizationId, organization);
      summaries.push(organization);
    }
    if (row.projectId && row.projectSlug && row.projectName) {
      organization.projects.push({
        id: row.projectId,
        slug: row.projectSlug,
        name: row.projectName,
        role: requireMembershipRole(row.projectRole ?? row.organizationRole),
        activatedAt: row.projectActivatedAt,
      });
    }
  }

  return {
    sessionValidAfter: first.sessionValidAfter,
    name: first.name,
    email: first.email,
    image: first.image,
    organizations: summaries,
  };
}

function organizationSummary(row: {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  organizationKind: OrganizationKind | null;
  organizationRole: string;
}): OrganizationSummary {
  return {
    id: row.organizationId,
    slug: row.organizationSlug,
    name: row.organizationName,
    kind: row.organizationKind ?? 'standard',
    role: requireMembershipRole(row.organizationRole),
    projects: [],
  };
}
