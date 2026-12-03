import {
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import { findings } from './findings.js';
import { projects } from './tenancy.js';

/**
 * Causal evidence from one conversation analysis.
 *
 * The same Finding cluster may play different roles in different conversations,
 * so relations are keyed by concrete observation fingerprints and analysis
 * revision. Finding ids are stored only as navigable aggregate endpoints.
 */
export const findingObservationRelations = sqliteTable(
  'finding_observation_relations',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    conversationId: text('conversation_id').notNull(),
    analysisRevision: text('analysis_revision').notNull(),
    rootFindingId: text('root_finding_id').notNull(),
    symptomFindingId: text('symptom_finding_id').notNull(),
    rootObservationFingerprint: text('root_observation_fingerprint').notNull(),
    symptomObservationFingerprint: text('symptom_observation_fingerprint').notNull(),
    confidence: real('confidence').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    relationUnique: unique('finding_observation_relations_unique').on(
      table.projectId,
      table.conversationId,
      table.analysisRevision,
      table.rootObservationFingerprint,
      table.symptomObservationFingerprint,
    ),
    rootFindingIdx: index('idx_finding_observation_relations_root').on(
      table.projectId,
      table.rootFindingId,
      table.analysisRevision,
    ),
    symptomFindingIdx: index('idx_finding_observation_relations_symptom').on(
      table.projectId,
      table.symptomFindingId,
      table.analysisRevision,
    ),
    rootFindingFk: foreignKey({
      columns: [table.projectId, table.rootFindingId],
      foreignColumns: [findings.projectId, findings.id],
    }).onDelete('cascade'),
    symptomFindingFk: foreignKey({
      columns: [table.projectId, table.symptomFindingId],
      foreignColumns: [findings.projectId, findings.id],
    }).onDelete('cascade'),
  }),
);
