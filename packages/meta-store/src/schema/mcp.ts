import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { organizations, projects } from './tenancy.js';

export type McpServerSourceKind = 'mcp' | 'openapi';
export type McpServerConnectionStatus = 'unknown' | 'reachable' | 'unreachable' | 'disabled';
export type McpPublishState = 'draft' | 'published' | 'deprecated' | 'archived';
export type McpPolicyEffect = 'allow' | 'deny';
export type McpPrincipalKind = 'user' | 'api_key';
export type McpPolicyAction = 'read' | 'invoke';
export type McpServerCredentialKind = 'static_secret' | 'oauth2';
export type McpCredentialAuthMethod = 'authorization_bearer' | 'x_api_key';
export type McpCredentialRole = 'primary' | 'backup';
export type McpAuthStatus = 'not_required' | 'missing' | 'active' | 'invalid' | 'revoked';
export type McpCredentialAuditActorKind = 'user' | 'api_key' | 'system';
export type McpCredentialAuditAction =
  | 'credential_created'
  | 'credential_tested'
  | 'credential_test_failed'
  | 'credential_promoted'
  | 'credential_paused'
  | 'credential_resumed'
  | 'credential_rotated'
  | 'credential_revoked';
export type McpCredentialAuditOutcome = 'succeeded' | 'failed';

export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    displayName: text('display_name').notNull(),
    sourceKind: text('source_kind').$type<McpServerSourceKind>().notNull(),
    baseUrl: text('base_url'),
    openapiSpecJson: text('openapi_spec_json', { mode: 'json' }).$type<Record<string, unknown>>(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    connectionStatus: text('connection_status')
      .$type<McpServerConnectionStatus>()
      .notNull()
      .default('unknown'),
    authStatus: text('auth_status').$type<McpAuthStatus>().notNull().default('not_required'),
    lastPingAt: integer('last_ping_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    projectEnabledIdx: index('idx_mcp_servers_project_enabled').on(table.projectId, table.enabled),
    projectServerUnique: uniqueIndex('idx_mcp_servers_project_server_unique').on(
      table.projectId,
      table.id,
    ),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    sourceKindCheck: check(
      'mcp_servers_source_kind_check',
      sql`${table.sourceKind} in ('mcp', 'openapi')`,
    ),
    connectionStatusCheck: check(
      'mcp_servers_connection_status_check',
      sql`${table.connectionStatus} in ('unknown', 'reachable', 'unreachable', 'disabled')`,
    ),
    authStatusCheck: check(
      'mcp_servers_auth_status_check',
      sql`${table.authStatus} in ('not_required', 'missing', 'active', 'invalid', 'revoked')`,
    ),
  }),
);

export const mcpServerCredentials = sqliteTable(
  'mcp_server_credentials',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    label: text('label'),
    kind: text('kind').$type<McpServerCredentialKind>().notNull().default('static_secret'),
    authMethod: text('auth_method').$type<McpCredentialAuthMethod>().notNull(),
    role: text('role').$type<McpCredentialRole>().notNull().default('backup'),
    encryptedSecret: text('encrypted_secret').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /**
     * Monotonic counter that bumps ONLY when the sealed secret material changes
     * (create = 1, explicit secret rotation = +1). It is the non-secret rotation
     * token the connection pool pairs with `id` to detect credential rotation:
     * label edits, pause/resume, promotion, and verification do NOT bump it.
     */
    secretVersion: integer('secret_version').notNull().default(1),
    lastVerifiedAt: integer('last_verified_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    serverIdx: index('idx_mcp_server_credentials_server').on(table.serverId),
    projectEnabledIdx: index('idx_mcp_server_credentials_project_enabled').on(
      table.projectId,
      table.enabled,
    ),
    /**
     * At most one *active* primary per server. The atomic cutover demotes the
     * current primary in the same `db.batch()` before promoting the verified
     * candidate, so this invariant is never violated mid-switch.
     */
    oneActivePrimaryPerServer: uniqueIndex('idx_mcp_server_credentials_one_primary')
      .on(table.serverId)
      .where(
        sql`${table.role} = 'primary' AND ${table.enabled} = 1 AND ${table.deletedAt} IS NULL`,
      ),
    serverProjectFk: foreignKey({
      columns: [table.projectId, table.serverId],
      foreignColumns: [mcpServers.projectId, mcpServers.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    kindCheck: check(
      'mcp_server_credentials_kind_check',
      sql`${table.kind} in ('static_secret', 'oauth2')`,
    ),
    authMethodCheck: check(
      'mcp_server_credentials_auth_method_check',
      sql`${table.authMethod} in ('authorization_bearer', 'x_api_key')`,
    ),
    roleCheck: check(
      'mcp_server_credentials_role_check',
      sql`${table.role} in ('primary', 'backup')`,
    ),
  }),
);

export const mcpTools = sqliteTable(
  'mcp_tools',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    normalizedToolName: text('normalized_tool_name').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    inputSchemaJson: text('input_schema_json', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    httpMethod: text('http_method'),
    httpPath: text('http_path'),
    publishState: text('publish_state').$type<McpPublishState>().notNull().default('draft'),
    catalogVersion: integer('catalog_version').notNull().default(1),
    lastSyncedAt: integer('last_synced_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    serverIdx: index('idx_mcp_tools_server').on(table.serverId),
    projectPublishIdx: index('idx_mcp_tools_project_publish').on(
      table.projectId,
      table.publishState,
    ),
    projectToolNameUnique: uniqueIndex('idx_mcp_tools_project_tool_unique')
      .on(table.projectId, table.normalizedToolName)
      .where(sql`${table.deletedAt} IS NULL`),
    serverProjectFk: foreignKey({
      columns: [table.projectId, table.serverId],
      foreignColumns: [mcpServers.projectId, mcpServers.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    publishStateCheck: check(
      'mcp_tools_publish_state_check',
      sql`${table.publishState} in ('draft', 'published', 'deprecated', 'archived')`,
    ),
  }),
);

export const mcpAccessPolicies = sqliteTable(
  'mcp_access_policies',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    effect: text('effect').$type<McpPolicyEffect>().notNull(),
    priority: integer('priority').notNull().default(0),
    principalKind: text('principal_kind').$type<McpPrincipalKind>().notNull(),
    principalRef: text('principal_ref').notNull(),
    scopeServerIdsJson: text('scope_server_ids_json', { mode: 'json' }).$type<string[]>(),
    scopeToolNamesJson: text('scope_tool_names_json', { mode: 'json' }).$type<string[]>(),
    actionsJson: text('actions_json', { mode: 'json' })
      .$type<McpPolicyAction[]>()
      .notNull()
      .default([]),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    projectPrincipalIdx: index('idx_mcp_access_policies_project_principal').on(
      table.projectId,
      table.principalKind,
      table.principalRef,
    ),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    effectCheck: check(
      'mcp_access_policies_effect_check',
      sql`${table.effect} in ('allow', 'deny')`,
    ),
    principalKindCheck: check(
      'mcp_access_policies_principal_kind_check',
      sql`${table.principalKind} in ('user', 'api_key')`,
    ),
  }),
);

/**
 * Project-level monotonic version counters for the MCP authorization state.
 *
 * Any policy mutation bumps `policyVersion`; any catalog (tool) mutation bumps
 * `catalogVersion`. The runtime compares these live counters against the version
 * attributes recorded on a session/execution to detect stale state.
 */
export const mcpRevisions = sqliteTable(
  'mcp_revisions',
  {
    projectId: text('project_id')
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    policyVersion: integer('policy_version').notNull().default(1),
    catalogVersion: integer('catalog_version').notNull().default(1),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    orgIdx: index('idx_mcp_revisions_org').on(table.orgId),
  }),
);

/**
 * Append-only lifecycle audit for a server's credentials.
 *
 * Rows are never updated or deleted: one immutable record per credential state
 * transition. The table stores only who/what/when — it intentionally omits secret
 * material, request parameters, and upstream result bodies.
 */
export const mcpCredentialAuditEvents = sqliteTable(
  'mcp_credential_audit_events',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    credentialId: text('credential_id'),
    actorKind: text('actor_kind').$type<McpCredentialAuditActorKind>().notNull(),
    actorRef: text('actor_ref').notNull(),
    action: text('action').$type<McpCredentialAuditAction>().notNull(),
    outcome: text('outcome').$type<McpCredentialAuditOutcome>().notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    projectServerIdx: index('idx_mcp_credential_audit_project_server').on(
      table.projectId,
      table.serverId,
      table.createdAt,
    ),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    actorKindCheck: check(
      'mcp_credential_audit_actor_kind_check',
      sql`${table.actorKind} in ('user', 'api_key', 'system')`,
    ),
    actionCheck: check(
      'mcp_credential_audit_action_check',
      sql`${table.action} in ('credential_created','credential_tested','credential_test_failed','credential_promoted','credential_paused','credential_resumed','credential_rotated','credential_revoked')`,
    ),
    outcomeCheck: check(
      'mcp_credential_audit_outcome_check',
      sql`${table.outcome} in ('succeeded', 'failed')`,
    ),
  }),
);
