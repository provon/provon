import { foreignKey, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { FindingDismissalReason, FindingReviewStatus } from '@provon/diagnostics/types';
import { findings } from './findings.js';

export const findingReviewHistory = sqliteTable(
  'finding_review_history',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    findingId: text('finding_id').notNull(),
    reviewStatus: text('review_status').$type<FindingReviewStatus>().notNull(),
    dismissalReason: text('dismissal_reason').$type<FindingDismissalReason>(),
    note: text('note'),
    reviewedAt: integer('reviewed_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    findingFk: foreignKey({
      columns: [table.projectId, table.findingId],
      foreignColumns: [findings.projectId, findings.id],
    }).onDelete('cascade'),
    findingIdx: index('idx_finding_review_history_finding').on(
      table.projectId,
      table.findingId,
      table.reviewedAt,
    ),
  }),
);
