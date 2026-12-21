import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { MemoryCitation, MemoryKind, MemoryStatus } from '@provon/memory';
import { projects } from './tenancy.js';

/**
 * Current project memories. Extraction run history belongs in telemetry, not
 * here (same split as Findings). One row is one present statement; deletion is
 * a hard remove plus a fingerprint tombstone. Fingerprint backs idempotent
 * dedup within a project. `status` is the soft lifecycle: `invalid` rows stay
 * for review but are excluded from agent retrieval.
 */
export const memories = sqliteTable(
  'memories',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    ruleId: text('rule_id').notNull(),
    kind: text('kind').$type<MemoryKind>().notNull(),
    status: text('status').$type<MemoryStatus>().notNull().default('active'),
    title: text('title'),
    content: text('content').notNull(),
    topicsJson: text('topics_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    confidence: real('confidence').notNull().default(0),
    fingerprint: text('fingerprint').notNull(),
    citationsJson: text('citations_json', { mode: 'json' })
      .$type<MemoryCitation[]>()
      .notNull()
      .default([]),
    revision: integer('revision').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    // Fingerprint is the unique natural key of a statement within a project:
    // re-observing a fact merges into the same row instead of duplicating it.
    fingerprintUnique: uniqueIndex('memories_project_fingerprint_unique').on(
      table.projectId,
      table.fingerprint,
    ),
    kindCheck: check(
      'memories_kind_check',
      sql`${table.kind} in ('user_preference', 'project_convention', 'architecture_decision', 'environment_fact', 'workflow')`,
    ),
    statusCheck: check('memories_status_check', sql`${table.status} in ('active', 'invalid')`),
  }),
);

/**
 * Project-scoped deletion tombstones keyed by the same `(project, fingerprint)`
 * natural key as {@link memories}. A hard delete records a tombstone first so a
 * later file sync or extraction re-observation cannot re-insert/reactivate the
 * statement. The row is deliberately separate from `memories`: tombstones are
 * the durable "never revive" fact and must survive the row deletion.
 */
export const memoryTombstones = sqliteTable(
  'memory_tombstones',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    /** Deleted memory row id for provenance; null when no row existed. */
    memoryId: text('memory_id'),
    deletedAt: integer('deleted_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.fingerprint] }),
    projectIdx: index('idx_memory_tombstones_project').on(table.projectId),
  }),
);
