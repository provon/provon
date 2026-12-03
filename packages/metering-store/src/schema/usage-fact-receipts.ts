import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { MeteredUsageFactInput } from '../usage/ledger.js';

/**
 * Per-fact receipts committed atomically with aggregate increments. Payloads
 * are a temporary warehouse delivery backlog, cleared only on acknowledgment.
 * Only delivered receipts past their immutable replay deadline can be pruned.
 */
export const usageFactReceipts = sqliteTable(
  'usage_fact_receipts',
  {
    id: text('id').notNull(),
    organizationId: text('organization_id').notNull(),
    occurredAt: integer('occurred_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
    payload: text('payload', { mode: 'json' }).$type<MeteredUsageFactInput>(),
    warehouseAttemptedAt: integer('warehouse_attempted_at')
      .notNull()
      .default(sql`0`),
    warehouseDeliveredAt: integer('warehouse_delivered_at'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.id] }),
    expirationIdx: index('idx_usage_fact_receipts_expiration').on(table.expiresAt),
    pendingIdx: index('idx_usage_fact_receipts_pending')
      .on(table.warehouseAttemptedAt, table.createdAt, table.id)
      .where(sql`${table.warehouseDeliveredAt} IS NULL`),
    deliveryCheck: check(
      'usage_fact_receipts_delivery_check',
      sql`
      (${table.warehouseDeliveredAt} IS NULL AND ${table.payload} IS NOT NULL)
      OR (${table.warehouseDeliveredAt} IS NOT NULL AND ${table.payload} IS NULL)`,
    ),
    deadlineCheck: check(
      'usage_fact_receipts_deadline_check',
      sql`${table.expiresAt} > ${table.occurredAt}`,
    ),
  }),
);
