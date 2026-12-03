import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type {
  FindingHandoffStatus,
  FindingWorkItemProvider,
  FindingWorkItemStatus,
  FindingWorkItemSyncStatus,
} from '@provon/diagnostics/work-items';
import { findings } from './findings.js';

export const findingHandoffs = sqliteTable(
  'finding_handoffs',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    findingId: text('finding_id').notNull(),
    provider: text('provider').$type<FindingWorkItemProvider>().notNull(),
    destinationJson: text('destination_json', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    status: text('status').$type<FindingHandoffStatus>().notNull().default('pending'),
    workItemId: text('work_item_id'),
    replacesWorkItemId: text('replaces_work_item_id'),
    lastError: text('last_error'),
    claimToken: text('claim_token'),
    claimExpiresAt: integer('claim_expires_at'),
    isCurrent: integer('is_current', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    findingFk: foreignKey({
      columns: [table.projectId, table.findingId],
      foreignColumns: [findings.projectId, findings.id],
      name: 'finding_handoffs_finding_fk',
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    currentFindingUnique: uniqueIndex('finding_handoffs_current_finding_unique')
      .on(table.projectId, table.findingId)
      .where(sql`${table.isCurrent} = 1`),
    findingIdx: index('idx_finding_handoffs_finding').on(
      table.projectId,
      table.findingId,
      table.createdAt,
    ),
    providerCheck: check(
      'finding_handoffs_provider_check',
      sql`${table.provider} in ('github', 'gitlab', 'linear', 'jira')`,
    ),
    statusCheck: check(
      'finding_handoffs_status_check',
      sql`${table.status} in ('pending', 'failed', 'completed')`,
    ),
    claimShapeCheck: check(
      'finding_handoffs_claim_shape_check',
      sql`(${table.claimToken} is null and ${table.claimExpiresAt} is null)
        or (${table.claimToken} is not null and ${table.claimExpiresAt} is not null)`,
    ),
    completionShapeCheck: check(
      'finding_handoffs_completion_shape_check',
      sql`(${table.status} = 'completed' and ${table.workItemId} is not null)
        or (${table.status} != 'completed' and ${table.workItemId} is null)`,
    ),
  }),
);

export const findingWorkItems = sqliteTable(
  'finding_work_items',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    handoffId: text('handoff_id').notNull(),
    findingId: text('finding_id').notNull(),
    provider: text('provider').$type<FindingWorkItemProvider>().notNull(),
    destinationJson: text('destination_json', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    externalId: text('external_id').notNull(),
    externalKey: text('external_key').notNull(),
    url: text('url').notNull(),
    status: text('status').$type<FindingWorkItemStatus>().notNull(),
    nativeStatusId: text('native_status_id'),
    nativeStatusName: text('native_status_name'),
    syncStatus: text('sync_status').$type<FindingWorkItemSyncStatus>().notNull().default('synced'),
    remoteUpdatedAt: integer('remote_updated_at'),
    lastSyncedAt: integer('last_synced_at').notNull(),
    lastError: text('last_error'),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    handoffFk: foreignKey({
      columns: [table.projectId, table.handoffId],
      foreignColumns: [findingHandoffs.projectId, findingHandoffs.id],
      name: 'finding_work_items_handoff_fk',
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    findingFk: foreignKey({
      columns: [table.projectId, table.findingId],
      foreignColumns: [findings.projectId, findings.id],
      name: 'finding_work_items_finding_fk',
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    primaryFindingUnique: uniqueIndex('finding_work_items_primary_finding_unique')
      .on(table.projectId, table.findingId)
      .where(sql`${table.isPrimary} = 1`),
    externalUnique: uniqueIndex('finding_work_items_external_unique').on(
      table.projectId,
      table.provider,
      table.externalId,
    ),
    handoffUnique: uniqueIndex('finding_work_items_handoff_unique').on(
      table.projectId,
      table.handoffId,
    ),
    findingIdx: index('idx_finding_work_items_finding').on(
      table.projectId,
      table.findingId,
      table.createdAt,
    ),
    syncIdx: index('idx_finding_work_items_sync').on(
      table.projectId,
      table.isPrimary,
      table.syncStatus,
      table.lastSyncedAt,
    ),
    providerCheck: check(
      'finding_work_items_provider_check',
      sql`${table.provider} in ('github', 'gitlab', 'linear', 'jira')`,
    ),
    statusCheck: check(
      'finding_work_items_status_check',
      sql`${table.status} in ('todo', 'doing', 'done', 'canceled', 'unknown')`,
    ),
    syncStatusCheck: check(
      'finding_work_items_sync_status_check',
      sql`${table.syncStatus} in ('synced', 'error')`,
    ),
  }),
);
