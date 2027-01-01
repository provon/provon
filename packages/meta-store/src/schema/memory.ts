import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { MemoryCitation, MemoryRecord, MemoryStatus, MemoryVisibility } from '@provon/memory';
import { organizations } from './tenancy.js';

/**
 * Organization memories: the team's shared, durable statements. Every row
 * belongs to the organization that owns it. `visibility` controls consumption:
 * `org` memories are injected into every project, `project` memories only into
 * `project_id` (their origin project). The memory library can always list every
 * memory in the organization.
 *
 * Fingerprint is the unique natural key inside its consumption scope
 * (organization-wide for `org`, project-wide for `project`) so re-observing a
 * fact merges into the same row. `status` is the simple lifecycle: `archived`
 * rows stay for review but are excluded from agent retrieval and context.
 */
export const memories = sqliteTable(
  'memories',
  {
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    projectId: text('project_id'),
    visibility: text('visibility').$type<MemoryVisibility>().notNull().default('org'),
    status: text('status').$type<MemoryStatus>().notNull().default('active'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    content: text('content').notNull(),
    topicsJson: text('topics_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    fingerprint: text('fingerprint').notNull(),
    citationsJson: text('citations_json', { mode: 'json' })
      .$type<MemoryCitation[]>()
      .notNull()
      .default([]),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.orgId, table.id] }),
    orgFingerprintUnique: uniqueIndex('memories_org_fingerprint_unique')
      .on(table.orgId, table.fingerprint)
      .where(sql`${table.visibility} = 'org'`),
    projectFingerprintUnique: uniqueIndex('memories_project_fingerprint_unique')
      .on(table.orgId, table.projectId, table.fingerprint)
      .where(sql`${table.visibility} = 'project'`),
    orgStatusIdx: index('idx_memories_org_status').on(table.orgId, table.status, table.updatedAt),
    orgProjectIdx: index('idx_memories_org_project').on(table.orgId, table.projectId),
    statusCheck: check('memories_status_check', sql`${table.status} in ('active', 'archived')`),
    visibilityCheck: check(
      'memories_visibility_check',
      sql`(${table.visibility} = 'org') OR (${table.visibility} = 'project' AND ${table.projectId} IS NOT NULL)`,
    ),
  }),
);

export type MemoryRow = typeof memories.$inferSelect;

export function recordToMemoryRow(record: MemoryRecord): typeof memories.$inferInsert {
  return {
    orgId: record.orgId,
    id: record.id,
    projectId: record.projectId,
    visibility: record.visibility,
    status: record.status,
    pinned: record.pinned ?? false,
    content: record.content,
    topicsJson: record.topics,
    fingerprint: record.fingerprint,
    citationsJson: record.citations,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function memoryRowToRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    visibility: row.visibility,
    status: row.status,
    pinned: Boolean(row.pinned),
    content: row.content,
    topics: row.topicsJson ?? [],
    fingerprint: row.fingerprint,
    citations: row.citationsJson ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
