import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';
import type { DeviceAgentConnections } from '@provon/auth/credentials/project-api-key-store';
import type {
  WidgetDefinition,
  WidgetLayoutDefinition,
} from '@provon/observability/dashboards/definition';
import type { OrganizationKind } from '@provon/tenancy/workspace-store';

export const organizations = sqliteTable(
  'organizations',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    kind: text('kind').$type<OrganizationKind>().notNull().default('standard'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    activeSlugUnique: uniqueIndex('idx_organizations_active_slug_unique')
      .on(table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    deletedIdx: index('idx_organizations_deleted').on(table.deletedAt),
  }),
);

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    rawPayloadRetentionDays: integer('raw_payload_retention_days').notNull().default(30),
    archiveEnabled: integer('archive_enabled').notNull().default(1),
    defaultDashboardId: text('default_dashboard_id'),
    activatedAt: integer('activated_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    orgIdx: index('idx_projects_org').on(table.orgId),
    activeSlugUnique: uniqueIndex('idx_projects_active_slug_unique')
      .on(table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    idOrgUnique: unique('projects_id_org_unique').on(table.id, table.orgId),
    deletedIdx: index('idx_projects_deleted').on(table.deletedAt),
  }),
);

export const dashboards = sqliteTable(
  'dashboards',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    idProjectUnique: unique('dashboards_id_project_unique').on(table.id, table.projectId),
    activeProjectNameIdx: index('idx_dashboards_active_project_name').on(
      table.projectId,
      table.deletedAt,
      table.name,
    ),
  }),
);

export const dashboardWidgets = sqliteTable(
  'dashboard_widgets',
  {
    id: text('id').notNull(),
    dashboardId: text('dashboard_id').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    title: text('title').notNull(),
    kind: text('kind').$type<WidgetDefinition['kind']>().notNull(),
    layout: text('layout', { mode: 'json' })
      .$type<WidgetLayoutDefinition>()
      .notNull()
      .default({ columnSpan: 3, rowSpan: 1 }),
    config: text('config', { mode: 'json' }).$type<WidgetDefinition['config']>().notNull(),
    position: integer('position').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.dashboardId, table.id] }),
    dashboardPositionUnique: unique('dashboard_widgets_dashboard_position_unique').on(
      table.dashboardId,
      table.position,
    ),
    dashboardProjectFk: foreignKey({
      columns: [table.dashboardId, table.projectId],
      foreignColumns: [dashboards.id, dashboards.projectId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    projectIdx: index('idx_dashboard_widgets_project').on(table.projectId),
  }),
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name'),
    emailVerified: integer('email_verified'),
    sessionValidAfter: integer('session_valid_after').notNull().default(0),
    image: text('image'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    emailLowerUnique: uniqueIndex('idx_users_email_lower_unique').on(sql`lower(${table.email})`),
  }),
);

export const organizationMemberships = sqliteTable(
  'organization_memberships',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    role: text('role').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    orgUserUnique: unique('organization_memberships_org_user_unique').on(table.orgId, table.userId),
    userOrgIdx: index('idx_organization_memberships_user_org').on(table.userId, table.orgId),
    roleCheck: check(
      'organization_memberships_role_check',
      sql`${table.role} in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')`,
    ),
  }),
);

export const projectMemberships = sqliteTable(
  'project_memberships',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    role: text('role').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    projectUserUnique: unique('project_memberships_project_user_unique').on(
      table.projectId,
      table.userId,
    ),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    organizationMembershipUserFk: foreignKey({
      columns: [table.orgId, table.userId],
      foreignColumns: [organizationMemberships.orgId, organizationMemberships.userId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    userProjectIdx: index('idx_project_memberships_user_project').on(table.userId, table.projectId),
    roleCheck: check(
      'project_memberships_role_check',
      sql`${table.role} in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')`,
    ),
  }),
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    scope: text('scope').$type<ApiKeyScope>().notNull().default('org'),
    /** Set only for `scope = 'project'` keys; null for organization-wide keys. */
    projectId: text('project_id').references(() => projects.id, {
      onDelete: 'cascade',
      onUpdate: 'cascade',
    }),
    capabilities: text('capabilities', { mode: 'json' }).$type<ApiKeyCapability[]>().notNull(),
    hashedSecretKey: text('hashed_secret_key').notNull().unique(),
    displaySecretKey: text('display_secret_key').notNull(),
    note: text('note'),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    deviceAgentConnections: text('device_agent_connections', {
      mode: 'json',
    }).$type<DeviceAgentConnections>(),
  },
  (table) => ({
    orgIdx: index('idx_api_keys_org').on(table.orgId),
    projectIdx: index('idx_api_keys_project').on(table.projectId),
    idOrgUnique: unique('api_keys_id_org_unique').on(table.id, table.orgId),
    scopeShapeCheck: check(
      'api_keys_scope_shape_check',
      sql`(${table.scope} = 'org' AND ${table.projectId} IS NULL) OR (${table.scope} = 'project' AND ${table.projectId} IS NOT NULL)`,
    ),
  }),
);
