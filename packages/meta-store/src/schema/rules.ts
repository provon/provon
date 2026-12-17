import { index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import type { Rule, RuleFamilySettings } from '@provon/rules';
import { projects } from './tenancy.js';

/**
 * Unified rule statements for every rule family (synchronous enforcement and
 * asynchronous diagnosis, and future families). Ownership is an open label on
 * the row; the neutral {@link Rule} carries no domain discriminator. The full
 * statement lives in `rule_json`; `enabled` is a queryable mirror of
 * `rule_json.enabled` and `rule_key` is the stable built-in semantic key.
 */
export const rules = sqliteTable(
  'rules',
  {
    id: text('id').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    owner: text('owner').notNull(),
    bindingId: text('binding_id').notNull(),
    ruleKey: text('rule_key').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    revision: integer('revision').notNull().default(1),
    ruleJson: text('rule_json', { mode: 'json' }).$type<Rule>().notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    naturalKeyUnique: unique('rules_project_owner_key_unique').on(
      table.projectId,
      table.owner,
      table.ruleKey,
    ),
    projectOwnerIdx: index('idx_rules_project_owner').on(table.projectId, table.owner),
  }),
);

/**
 * Family-wide settings keyed by project and open owner. One document per family
 * (for example the enforcement mode/evidence policy or diagnosis scheduling).
 */
export const ruleFamilySettings = sqliteTable(
  'rule_family_settings',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    owner: text('owner').notNull(),
    settingsJson: text('settings_json', { mode: 'json' }).$type<RuleFamilySettings>().notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.owner] }),
  }),
);
