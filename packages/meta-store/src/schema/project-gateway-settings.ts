import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { projects } from './tenancy.js';

export const projectGatewaySettings = sqliteTable('project_gateway_settings', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  configJson: text('config_json', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  encryptedSecret: text('encrypted_secret'),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
