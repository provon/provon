import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { projects } from './tenancy.js';

/**
 * Project-level MCP tool gateway master switch.
 *
 * The row is created lazily on the first pause; its absence means the gateway
 * is on. It is a single project-wide axis, independent of per-server `enabled`
 * on `mcp_servers`: when off, the MCP ingress advertises no tools and rejects
 * every call, including hosted (built-in) tools.
 */
export const projectMcpGatewaySettings = sqliteTable('project_mcp_gateway_settings', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
