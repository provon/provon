import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DiagnosticBackfillStatus } from '@provon/diagnostics/rules/backfills';
import { projects } from './tenancy.js';

/** Progress for a diagnostic-rule sweep; project deletion cascades its records. */
export const diagnosticBackfills = sqliteTable(
  'diagnostic_backfills',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    ruleId: text('rule_id').notNull(),
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
    maxConversations: integer('max_conversations').notNull(),
    status: text('status').$type<DiagnosticBackfillStatus>().notNull().default('queued'),
    scannedConversations: integer('scanned_conversations').notNull().default(0),
    runsCreated: integer('runs_created').notNull().default(0),
    page: integer('page').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    errorMessage: text('error_message'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    targetIdx: index('idx_diagnostic_backfills_target').on(
      table.projectId,
      table.ruleId,
      table.createdAt,
    ),
    statusCheck: check(
      'diagnostic_backfills_status_check',
      sql`${table.status} in ('queued', 'running', 'completed', 'failed')`,
    ),
  }),
);
