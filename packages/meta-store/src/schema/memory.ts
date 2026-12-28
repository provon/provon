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
import type { MemoryCitation, MemoryKind, MemoryRecord, MemoryStatus } from '@provon/memory';
import { projects } from './tenancy.js';

/**
 * Project memories: the team's shared, durable statements. Fingerprint is the
 * unique natural key within a project (re-observing a fact merges into the
 * same row). `status` is the simple lifecycle: `archived` rows stay for review
 * but are excluded from agent retrieval and context.
 */
export const memories = sqliteTable(
  'memories',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    kind: text('kind').$type<MemoryKind>().notNull(),
    status: text('status').$type<MemoryStatus>().notNull().default('active'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    title: text('title'),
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
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    fingerprintUnique: uniqueIndex('memories_project_fingerprint_unique').on(
      table.projectId,
      table.fingerprint,
    ),
    projectStatusIdx: index('idx_memories_project_status').on(
      table.projectId,
      table.status,
      table.updatedAt,
    ),
    kindCheck: check(
      'memories_kind_check',
      sql`${table.kind} in ('user_preference', 'project_convention', 'architecture_decision', 'environment_fact', 'workflow')`,
    ),
    statusCheck: check('memories_status_check', sql`${table.status} in ('active', 'archived')`),
  }),
);

export type MemoryRow = typeof memories.$inferSelect;

export function recordToMemoryRow(record: MemoryRecord): typeof memories.$inferInsert {
  return {
    projectId: record.projectId,
    id: record.id,
    kind: record.kind,
    status: record.status,
    pinned: record.pinned ?? false,
    title: record.title ?? null,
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
    projectId: row.projectId,
    kind: row.kind,
    status: row.status,
    pinned: Boolean(row.pinned),
    ...(row.title ? { title: row.title } : {}),
    content: row.content,
    topics: row.topicsJson ?? [],
    fingerprint: row.fingerprint,
    citations: row.citationsJson ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
