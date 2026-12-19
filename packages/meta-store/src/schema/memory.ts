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
 * here (same split as Findings). One row is one active/superseded/expired
 * statement; fingerprint backs idempotent dedup within a project.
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
    title: text('title'),
    content: text('content').notNull(),
    topicsJson: text('topics_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    confidence: real('confidence').notNull().default(0),
    status: text('status').$type<MemoryStatus>().notNull().default('active'),
    fingerprint: text('fingerprint').notNull(),
    citationsJson: text('citations_json', { mode: 'json' })
      .$type<MemoryCitation[]>()
      .notNull()
      .default([]),
    expiresAt: integer('expires_at'),
    revision: integer('revision').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    statusIdx: index('idx_memories_project_status').on(table.projectId, table.status),
    // Fingerprint is the unique natural key of a statement within a project:
    // re-observing a fact reactivates the same row instead of duplicating it.
    fingerprintUnique: uniqueIndex('memories_project_fingerprint_unique').on(
      table.projectId,
      table.fingerprint,
    ),
    expiryIdx: index('idx_memories_expiry').on(table.status, table.expiresAt),
    kindCheck: check(
      'memories_kind_check',
      sql`${table.kind} in ('user_preference', 'project_convention', 'architecture_decision', 'environment_fact', 'workflow')`,
    ),
    statusCheck: check(
      'memories_status_check',
      sql`${table.status} in ('active', 'superseded', 'expired')`,
    ),
  }),
);
