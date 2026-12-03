import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const backgroundCoordinatorLeases = sqliteTable(
  'background_coordinator_leases',
  {
    coordinatorKey: text('coordinator_key').primaryKey().notNull(),
    ownerId: text('owner_id'),
    nextRunAt: integer('next_run_at').notNull(),
    lockedUntil: integer('locked_until'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    lockedUntilIdx: index('idx_background_coordinator_leases_next_run').on(table.nextRunAt),
  }),
);
