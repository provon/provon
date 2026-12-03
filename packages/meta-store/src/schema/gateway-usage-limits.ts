import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { apiKeys, organizations, projects } from './tenancy.js';

export const gatewayUsagePolicies = sqliteTable(
  'gateway_usage_policies',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: text('project_id'),
    apiKeyId: text('api_key_id'),
    model: text('model'),
    metric: text('metric').notNull(),
    mode: text('mode').notNull(),
    limitUnits: integer('limit_units'),
    limitUsdNanos: integer('limit_usd_nanos'),
    windowPolicy: text('window_policy').notNull(),
    customWindowSeconds: integer('custom_window_seconds'),
    timezone: text('timezone').notNull().default('UTC'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    lookupIdx: index('idx_gateway_usage_policies_lookup').on(
      table.orgId,
      table.projectId,
      table.apiKeyId,
      table.enabled,
      table.deletedAt,
    ),
    activeMatchIdx: index('idx_gateway_usage_policies_active_match').on(
      table.orgId,
      table.enabled,
      table.deletedAt,
      table.projectId,
      table.apiKeyId,
      table.model,
    ),
    projectOrgFk: foreignKey({
      columns: [table.projectId, table.orgId],
      foreignColumns: [projects.id, projects.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    apiKeyScopeFk: foreignKey({
      columns: [table.apiKeyId, table.projectId, table.orgId],
      foreignColumns: [apiKeys.id, apiKeys.projectId, apiKeys.orgId],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    scopeShapeCheck: check(
      'gateway_usage_policies_scope_shape_check',
      sql`(${table.apiKeyId} IS NULL OR ${table.projectId} IS NOT NULL)`,
    ),
    metricCheck: check(
      'gateway_usage_policies_metric_check',
      sql`${table.metric} in ('requests', 'tokens', 'cost_usd')`,
    ),
    modeCheck: check(
      'gateway_usage_policies_mode_check',
      sql`${table.mode} in ('rate_limit', 'budget')`,
    ),
    windowPolicyCheck: check(
      'gateway_usage_policies_window_policy_check',
      sql`${table.windowPolicy} in ('minute', 'hour', 'day', 'week', 'month', 'quarter', 'year', 'custom', 'lifetime')`,
    ),
    limitCheck: check(
      'gateway_usage_policies_limit_check',
      sql`(
        (${table.metric} = 'cost_usd' AND ${table.limitUsdNanos} IS NOT NULL AND ${table.limitUnits} IS NULL AND ${table.limitUsdNanos} >= 0)
        OR
        (${table.metric} != 'cost_usd' AND ${table.limitUnits} IS NOT NULL AND ${table.limitUsdNanos} IS NULL AND ${table.limitUnits} >= 0)
      )`,
    ),
    customWindowCheck: check(
      'gateway_usage_policies_custom_window_check',
      sql`(${table.windowPolicy} != 'custom' OR ${table.customWindowSeconds} IS NOT NULL)`,
    ),
  }),
);
