import { check, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { projects } from './tenancy.js';

export const projectConnectors = sqliteTable(
  'project_integrations',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    kind: text('kind').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    status: text('status').notNull().default('configured'),
    configJson: text('config_json', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    encryptedSecret: text('encrypted_secret'),
    lastSyncAt: integer('last_sync_at'),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.kind] }),
    statusCheck: check(
      'project_integrations_status_check',
      sql`${table.status} in ('not_configured', 'configured', 'error')`,
    ),
    enabledUpdatedIdx: index('idx_project_integrations_enabled_updated').on(
      table.enabled,
      table.updatedAt,
    ),
  }),
);
