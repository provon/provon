import { foreignKey, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { findings } from './findings.js';

/**
 * One durable per-conversation occurrence for a Finding cluster.
 *
 * The row is the source of truth for both distinct-conversation impact and the
 * bounded occurrence detail shown by readers. Keeping the detail here avoids
 * rewriting the large Finding row for every repeated detection.
 */
export const findingConversations = sqliteTable(
  'finding_conversations',
  {
    projectId: text('project_id').notNull(),
    findingId: text('finding_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    latestTraceId: text('latest_trace_id'),
    detectionTimestampsJson: text('detection_timestamps_json', { mode: 'json' })
      .$type<number[]>()
      .notNull()
      .default([]),
    trimmedDetectionCount: integer('trimmed_detection_count').notNull().default(0),
    lastDetectedAt: integer('last_detected_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.findingId, table.conversationId] }),
    recentIdx: index('idx_finding_conversations_recent').on(
      table.projectId,
      table.findingId,
      table.lastDetectedAt,
    ),
    findingFk: foreignKey({
      columns: [table.projectId, table.findingId],
      foreignColumns: [findings.projectId, findings.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
  }),
);
