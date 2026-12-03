import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import type {
  DiagnosticRuleConfiguration,
  DiagnosticRuleKey,
  DiagnosticRuleStatus,
} from '@provon/diagnostics/rules/definitions';
import { projects } from './tenancy.js';

export const diagnosticRules = sqliteTable(
  'diagnostic_rules',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    ruleKey: text('rule_key').$type<DiagnosticRuleKey>().notNull(),
    status: text('status').$type<DiagnosticRuleStatus>().notNull().default('enabled'),
    configurationJson: text('configuration_json', { mode: 'json' })
      .$type<DiagnosticRuleConfiguration>()
      .notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    ruleKeyUnique: unique('diagnostic_rules_project_key_unique').on(table.projectId, table.ruleKey),
    statusCheck: check(
      'diagnostic_rules_status_check',
      sql`${table.status} in ('enabled', 'disabled')`,
    ),
    statusIdx: index('idx_diagnostic_rules_project_status').on(
      table.projectId,
      table.status,
      table.updatedAt,
    ),
  }),
);
