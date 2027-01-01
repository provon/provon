import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { organizations } from './tenancy.js';

export const organizationGatewaySettings = sqliteTable('organization_gateway_settings', {
  orgId: text('org_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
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
