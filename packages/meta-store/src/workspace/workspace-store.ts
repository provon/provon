import type { WorkspaceDb } from '../db/scopes.js';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import {
  ProjectCapacityLimitError,
  WorkspaceNotFoundError,
  sanitizeOptionalText,
  sanitizeWorkspaceName,
  slugifyWorkspaceName,
  type CreateOrganizationInput,
  type CreateProjectInput,
  type ActorWorkspaceStore,
  type OrganizationKind,
  type ProjectActivationStore,
  type SystemOrganization,
  type SystemProject,
  type SystemWorkspaceCatalog,
  type WorkspaceOrganization,
  type WorkspaceProject,
} from '@provon/tenancy/workspace-store';
import {
  createOrganizationId,
  createOrganizationMembershipId,
  createProjectId,
} from '@provon/tenancy/uuidv7-workspace-id';
import { requireMembershipRole } from '@provon/auth/access/roles';

import {
  dashboards,
  dashboardWidgets,
  organizationMemberships,
  organizations,
  projectMemberships,
  projects,
} from '../schema/tenancy.js';
import { prepareInitialProjectDashboard } from '../dashboards/dashboard-store.js';

type MetaDbBatchItem = Parameters<WorkspaceDb['batch']>[0][number];
type MetaDbBatch = [MetaDbBatchItem, ...MetaDbBatchItem[]];

export class DrizzleSystemWorkspaceCatalog implements SystemWorkspaceCatalog {
  constructor(private readonly db: WorkspaceDb) {}

  async resolveOrganizationId(projectId: string): Promise<string> {
    const row = await this.db
      .select({ organizationId: projects.orgId })
      .from(projects)
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1)
      .get();
    if (!row) throw new WorkspaceNotFoundError(`Project not found: ${projectId}`);
    return row.organizationId;
  }

  async listOrganizations(): Promise<SystemOrganization[]> {
    const rows = await this.db
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
      })
      .from(organizations)
      .where(isNull(organizations.deletedAt))
      .orderBy(asc(organizations.createdAt), asc(organizations.name));

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: requireOrganizationKind(row.kind),
    }));
  }

  async listProjects(organizationId?: string): Promise<SystemProject[]> {
    const trimmedOrganizationId = sanitizeOptionalText(organizationId);
    const where = trimmedOrganizationId
      ? and(isNull(projects.deletedAt), eq(projects.orgId, trimmedOrganizationId))
      : isNull(projects.deletedAt);
    const rows = await this.db
      .select({
        id: projects.id,
        slug: projects.slug,
        organizationId: projects.orgId,
        name: projects.name,
        description: projects.description,
        activatedAt: projects.activatedAt,
      })
      .from(projects)
      .where(where)
      .orderBy(asc(projects.createdAt), asc(projects.name));

    return rows;
  }

  async getOrganization(organizationId: string): Promise<SystemOrganization | null> {
    const row = await this.db
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
      })
      .from(organizations)
      .where(and(eq(organizations.id, organizationId), isNull(organizations.deletedAt)))
      .limit(1)
      .get();
    return row
      ? { id: row.id, slug: row.slug, name: row.name, kind: requireOrganizationKind(row.kind) }
      : null;
  }

  async getProject(projectId: string): Promise<SystemProject | null> {
    const row = await this.db
      .select({
        id: projects.id,
        slug: projects.slug,
        organizationId: projects.orgId,
        name: projects.name,
        description: projects.description,
        activatedAt: projects.activatedAt,
      })
      .from(projects)
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1)
      .get();
    return row ?? null;
  }
}

export class DrizzleWorkspaceStore implements ActorWorkspaceStore, ProjectActivationStore {
  constructor(private readonly db: WorkspaceDb) {}

  async listOrganizations(actorUserId: string): Promise<WorkspaceOrganization[]> {
    const rows = await this.db
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        kind: organizations.kind,
        role: organizationMemberships.role,
      })
      .from(organizationMemberships)
      .innerJoin(organizations, eq(organizations.id, organizationMemberships.orgId))
      .where(and(eq(organizationMemberships.userId, actorUserId), isNull(organizations.deletedAt)))
      .orderBy(asc(organizations.createdAt), asc(organizations.name));

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: requireOrganizationKind(row.kind),
      role: requireMembershipRole(row.role),
    }));
  }

  async listProjects(actorUserId: string, organizationId?: string): Promise<WorkspaceProject[]> {
    const trimmedOrganizationId = sanitizeOptionalText(organizationId);
    const conditions = [
      isNull(projects.deletedAt),
      eq(organizationMemberships.userId, actorUserId),
    ];
    if (trimmedOrganizationId) {
      conditions.push(eq(projects.orgId, trimmedOrganizationId));
    }

    const rows = await this.db
      .select({
        id: projects.id,
        slug: projects.slug,
        orgId: projects.orgId,
        name: projects.name,
        description: projects.description,
        activatedAt: projects.activatedAt,
        orgRole: organizationMemberships.role,
        projectRole: projectMemberships.role,
      })
      .from(projects)
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.orgId, projects.orgId),
          eq(organizationMemberships.userId, actorUserId),
        ),
      )
      .leftJoin(
        projectMemberships,
        and(
          eq(projectMemberships.projectId, projects.id),
          eq(projectMemberships.userId, actorUserId),
        ),
      )
      .where(and(...conditions))
      .orderBy(asc(projects.createdAt), asc(projects.name));

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      organizationId: row.orgId,
      name: row.name,
      description: row.description ?? '',
      activatedAt: row.activatedAt,
      role: requireMembershipRole(row.projectRole ?? row.orgRole),
    }));
  }

  async createOrganization(input: CreateOrganizationInput): Promise<WorkspaceOrganization> {
    const name = sanitizeWorkspaceName(input.name, 'Organization name');
    const now = Date.now();
    const orgId = createOrganizationId();
    const membershipId = createOrganizationMembershipId();
    const slug = await this.uniqueOrganizationSlug(slugifyWorkspaceName(name));

    await this.db.insert(organizations).values({
      id: orgId,
      slug,
      name,
      kind: 'standard',
      createdAt: now,
      updatedAt: now,
    });
    await this.db.insert(organizationMemberships).values({
      id: membershipId,
      orgId,
      userId: input.actorUserId,
      role: 'OWNER',
      createdAt: now,
      updatedAt: now,
    });

    return {
      id: orgId,
      slug,
      name,
      kind: 'standard',
      role: 'OWNER',
    };
  }

  async createProject(input: CreateProjectInput): Promise<WorkspaceProject> {
    const name = sanitizeWorkspaceName(input.name, 'Project name');
    const description = sanitizeOptionalText(input.description);
    const membership = await this.db
      .select({
        id: organizationMemberships.id,
        role: organizationMemberships.role,
      })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.orgId, input.organizationId),
          eq(organizationMemberships.userId, input.actorUserId),
        ),
      )
      .limit(1)
      .get();
    if (!membership) throw new WorkspaceNotFoundError('Organization not found');

    const now = Date.now();
    const projectId = createProjectId();
    const slug = await this.uniqueProjectSlug(slugifyWorkspaceName(name));

    await this.insertProjectWithInitialDashboard(
      {
        id: projectId,
        orgId: input.organizationId,
        slug,
        name,
        description,
        createdAt: now,
        updatedAt: now,
      },
      input.maxActiveProjects,
    );

    return {
      id: projectId,
      slug,
      organizationId: input.organizationId,
      name,
      description,
      activatedAt: null,
      role: requireMembershipRole(membership.role),
    };
  }

  async markProjectActivated(input: { projectId: string; activatedAt: number }): Promise<void> {
    const projectId = sanitizeWorkspaceName(input.projectId, 'Project id');
    await this.db
      .update(projects)
      .set({ activatedAt: input.activatedAt, updatedAt: input.activatedAt })
      .where(
        and(eq(projects.id, projectId), isNull(projects.activatedAt), isNull(projects.deletedAt)),
      );
  }

  private async insertProjectWithInitialDashboard(
    project: typeof projects.$inferInsert,
    maxActiveProjects?: number | null,
  ): Promise<void> {
    const seed = prepareInitialProjectDashboard({
      projectId: project.id,
      now: project.createdAt,
    });
    const projectInsert = this.db.insert(projects).select((query) =>
      query
        .select({
          id: sql<string>`${project.id}`.as('id'),
          orgId: sql<string>`${project.orgId}`.as('org_id'),
          slug: sql<string>`${project.slug}`.as('slug'),
          name: sql<string>`${project.name}`.as('name'),
          description: sql<string>`${project.description ?? ''}`.as('description'),
          rawPayloadRetentionDays: sql<number>`30`.as('raw_payload_retention_days'),
          archiveEnabled: sql<number>`1`.as('archive_enabled'),
          defaultDashboardId: sql<string>`${seed.id}`.as('default_dashboard_id'),
          activatedAt: sql<number | null>`NULL`.as('activated_at'),
          createdAt: sql<number>`${project.createdAt}`.as('created_at'),
          updatedAt: sql<number>`${project.updatedAt}`.as('updated_at'),
          deletedAt: sql<number | null>`NULL`.as('deleted_at'),
        })
        .from(organizations)
        .where(
          and(
            eq(organizations.id, project.orgId),
            isNull(organizations.deletedAt),
            ...(maxActiveProjects != null
              ? [
                  sql`(SELECT COUNT(*) FROM ${projects}
                       WHERE ${projects.orgId} = ${project.orgId}
                         AND ${projects.deletedAt} IS NULL) < ${maxActiveProjects}`,
                ]
              : []),
          ),
        ),
    );
    const dashboardInsert = this.db.insert(dashboards).select((query) =>
      query
        .select({
          id: sql<string>`${seed.dashboard.id}`.as('id'),
          projectId: projects.id,
          name: sql<string>`${seed.dashboard.name}`.as('name'),
          description: sql<string>`${seed.dashboard.description}`.as('description'),
          createdAt: sql<number>`${seed.dashboard.createdAt}`.as('created_at'),
          updatedAt: sql<number>`${seed.dashboard.updatedAt}`.as('updated_at'),
          deletedAt: sql<number | null>`NULL`.as('deleted_at'),
        })
        .from(projects)
        .where(eq(projects.id, project.id)),
    );
    const widgetInserts = seed.widgets.map((widget) =>
      this.db.insert(dashboardWidgets).select((query) =>
        query
          .select({
            id: sql<string>`${widget.id}`.as('id'),
            dashboardId: dashboards.id,
            projectId: dashboards.projectId,
            title: sql<string>`${widget.title}`.as('title'),
            kind: sql<typeof widget.kind>`${widget.kind}`.as('kind'),
            layout: sql<typeof widget.layout>`${sql.param(
              widget.layout,
              dashboardWidgets.layout,
            )}`.as('layout'),
            config: sql<
              typeof widget.config
            >`${sql.param(widget.config, dashboardWidgets.config)}`.as('config'),
            position: sql<number>`${widget.position}`.as('position'),
            createdAt: sql<number>`${widget.createdAt}`.as('created_at'),
            updatedAt: sql<number>`${widget.updatedAt}`.as('updated_at'),
          })
          .from(dashboards)
          .where(eq(dashboards.id, seed.id)),
      ),
    );
    const queries: MetaDbBatch = [projectInsert, dashboardInsert, ...widgetInserts];
    await this.db.batch(queries);

    const inserted = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, project.id))
      .limit(1)
      .get();
    if (!inserted) {
      if (maxActiveProjects != null) throw new ProjectCapacityLimitError(maxActiveProjects);
      throw new Error('Project creation did not insert a project');
    }
  }

  private async uniqueOrganizationSlug(base: string): Promise<string> {
    return this.uniqueSlug(base, async (candidate) => {
      const row = await this.db
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.slug, candidate))
        .limit(1)
        .get();
      return Boolean(row);
    });
  }

  private async uniqueProjectSlug(base: string): Promise<string> {
    return this.uniqueSlug(base, async (candidate) => {
      const row = await this.db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.slug, candidate))
        .limit(1)
        .get();
      return Boolean(row);
    });
  }

  private async uniqueSlug(
    base: string,
    exists: (candidate: string) => Promise<boolean>,
  ): Promise<string> {
    if (!(await exists(base))) return base;

    let suffix = 2;
    while (await exists(`${base}-${suffix}`)) suffix += 1;
    return `${base}-${suffix}`;
  }
}

function requireOrganizationKind(value: string | null): OrganizationKind {
  if (value === 'standard' || value === 'host') return value;
  throw new Error(`Invalid organization kind "${value ?? ''}"`);
}
