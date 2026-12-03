import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import type {
  FindingDismissalReason,
  FindingResolutionStatus,
  FindingReviewStatus,
  FindingSeverity,
} from '@provon/diagnostics/types';
import type { FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import { projects } from './tenancy.js';

export const findings = sqliteTable(
  'findings',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    clusterFingerprint: text('cluster_fingerprint').notNull(),
    fingerprintVersion: text('fingerprint_version').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    rootCauseSummary: text('root_cause_summary'),
    suggestedFix: text('suggested_fix'),
    evidenceJson: text('evidence_json', { mode: 'json' })
      .$type<EvidenceReference[]>()
      .notNull()
      .default([]),
    confidence: real('confidence').notNull(),
    metadataJson: text('metadata_json', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    severity: text('severity').$type<FindingSeverity>().notNull(),
    score: real('score').notNull(),
    /**
     * Queue ranking keys, maintained by the store on every write.
     *
     * The Findings list orders by regression, then severity, then impact, and
     * filters by stage. Derived at query time these were `CASE` and
     * `json_extract`/`json_array_length` expressions that no index could serve;
     * `@provon/diagnostics/findings/ranking` owns how each value is computed.
     */
    regressionPriority: integer('regression_priority').notNull().default(0),
    severityRank: integer('severity_rank').notNull().default(0),
    impactCount: integer('impact_count').notNull().default(0),
    /**
     * Optimistic-concurrency revision. Every CAS update increments this by 1;
     * the UPDATE's WHERE clause requires the previously-read value so concurrent
     * writers detect conflicts instead of silently clobbering each other.
     */
    updateRevision: integer('update_revision').notNull().default(0),
    /**
     * Agent-loop stage this finding surfaced in, derived from the finding type and
     * maintained on every write.
     */
    stage: text('stage').$type<FindingStage>(),
    /**
     * Stable finding type. Every Finding carries a builtin type, validated
     * fail-closed by the store; the derived stage column follows it.
     */
    categoryKey: text('category_key').notNull(),
    /** How the candidate was admitted: deterministic rule detection or model review. */
    admissionSource: text('admission_source').notNull().$type<'deterministic' | 'model'>(),
    reviewStatus: text('review_status')
      .$type<FindingReviewStatus>()
      .notNull()
      .default('unreviewed'),
    dismissalReason: text('dismissal_reason').$type<FindingDismissalReason>(),
    resolutionStatus: text('resolution_status')
      .$type<FindingResolutionStatus>()
      .notNull()
      .default('unresolved'),
    firstSeenAt: integer('first_seen_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    diagnosticAnchorJson: text('diagnostic_anchor_json', {
      mode: 'json',
    }).$type<EvidenceLocation | null>(),
    evidenceWindowJson: text('evidence_window_json', { mode: 'json' })
      .$type<EvidenceWindow>()
      .notNull(),
    analysisRevision: text('analysis_revision').notNull(),
    evidenceSnapshotRevision: text('evidence_snapshot_revision'),
    evidenceThroughMs: integer('evidence_through_ms').notNull(),
    reviewedAt: integer('reviewed_at'),
    resolvedAt: integer('resolved_at'),
    regressedAt: integer('regressed_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    clusterFingerprintUnique: unique('findings_project_cluster_fingerprint_unique').on(
      table.projectId,
      table.clusterFingerprint,
    ),
    // Serves the default queue ordering and its keyset pagination:
    // regression, severity, impact, recency, id — all stored columns.
    queueRankIdx: index('idx_findings_project_queue_rank').on(
      table.projectId,
      table.regressionPriority,
      table.severityRank,
      table.impactCount,
      table.lastSeenAt,
      table.id,
    ),
    // Serves the queue facet counts and the stats histogram, which filter a
    // project by lifecycle over a lastSeenAt window.
    lifecycleIdx: index('idx_findings_project_lifecycle').on(
      table.projectId,
      table.reviewStatus,
      table.resolutionStatus,
      table.lastSeenAt,
    ),
    stageIdx: index('idx_findings_project_stage').on(
      table.projectId,
      table.stage,
      table.lastSeenAt,
    ),
    categoryKeyIdx: index('idx_findings_project_category_key').on(
      table.projectId,
      table.categoryKey,
      table.lastSeenAt,
    ),
    reviewStatusCheck: check(
      'findings_review_status_check',
      sql`${table.reviewStatus} in ('unreviewed', 'confirmed', 'dismissed')`,
    ),
    resolutionStatusCheck: check(
      'findings_resolution_status_check',
      sql`${table.resolutionStatus} in ('unresolved', 'awaiting_verification', 'resolved', 'regressed')`,
    ),
    severityCheck: check(
      'findings_severity_check',
      sql`${table.severity} in ('critical', 'high', 'medium', 'low', 'info')`,
    ),
    evidenceThroughCheck: check(
      'findings_evidence_through_check',
      sql`${table.evidenceThroughMs} >= 0`,
    ),
    admissionSourceCheck: check(
      'findings_admission_source_check',
      sql`${table.admissionSource} in ('deterministic', 'model')`,
    ),
  }),
);
