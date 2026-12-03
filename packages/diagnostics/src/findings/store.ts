import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import type { Finding, FindingListItem } from './finding.js';
import type { FindingStats, GetFindingStatsOptions } from './stats.js';
import type {
  FindingObservationRelationCandidate,
  FindingObservationRelation,
  FindingDismissalReason,
  FindingResolutionStatus,
  FindingReviewHistoryEntry,
  FindingReviewStatus,
  FindingSeverity,
} from './types.js';
import type { FindingStage } from '../taxonomy/finding-types.js';
import { FINDING_WORK_ITEM_PROVIDERS } from '../work-items/types.js';

export interface UpsertFindingInput {
  id: string;
  clusterFingerprint: string;
  fingerprintVersion: string;
  conversationId: string | null;
  /** Trace the current detection came from, attached to the occurrence. */
  traceId: string | null;
  severity: FindingSeverity;
  score: number;
  confidence: number;
  title: string;
  summary: string | null;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  diagnosticAnchor: EvidenceLocation | null;
  evidenceRefs: EvidenceReference[];
  evidenceWindow: EvidenceWindow;
  metadata: Record<string, unknown>;
  /** Builtin finding type; validated fail-closed by the store. */
  categoryKey: string;
  /** How the candidate was admitted: deterministic signal detection or a model call. */
  admissionSource: 'deterministic' | 'model';
  analysisRevision: string;
  evidenceSnapshotRevision: string | null;
  evidenceThroughMs: number;
  detectedAt: number;
  recordedAt: number;
}

export interface UpdateFindingInput {
  reviewStatus?: FindingReviewStatus;
  dismissalReason?: FindingDismissalReason | null;
  resolutionStatus?: FindingResolutionStatus;
  severity?: FindingSeverity;
  score?: number;
  metadata?: Record<string, unknown>;
  /** Reclassify to a different taxonomy category key; the derived family follows. */
  categoryKey?: string;
  admissionSource?: 'deterministic' | 'model';
  resolvedAt?: number | null;
  regressedAt?: number | null;
}

export const FINDING_QUEUES = ['active', 'resolved', 'ignored'] as const;
export type FindingQueue = (typeof FINDING_QUEUES)[number];

export interface RecordFindingAnalysisInput {
  conversationId: string;
  analysisRevision: string;
  findings: readonly {
    observationFingerprint: string;
    finding: UpsertFindingInput;
  }[];
  causalRelations: readonly FindingObservationRelationCandidate[];
}

/**
 * Where a Finding's repair is tracked: the provider of its primary work item,
 * else the provider of its current handoff, else `none` (not handed off).
 */
export const FINDING_TRACKERS = [...FINDING_WORK_ITEM_PROVIDERS, 'none'] as const;
export type FindingTracker = (typeof FINDING_TRACKERS)[number];

export interface FindingFilters {
  queue?: FindingQueue;
  reviewStatus?: FindingReviewStatus;
  resolutionStatus?: FindingResolutionStatus;
  severities?: FindingSeverity[];
  stages?: FindingStage[];
  trackers?: FindingTracker[];
  searchText?: string;
  minScore?: number;
  minConfidence?: number;
  lastSeenAfter?: number;
  lastSeenBefore?: number;
}

export interface FindingListOptions extends FindingFilters {
  limit?: number;
  cursor?: FindingListCursor | null;
}

export interface FindingListCursor {
  regressionPriority: number;
  severityRank: number;
  impactCount: number;
  lastSeenAt: number;
  id: string;
}

export interface FindingPage {
  items: FindingListItem[];
  limit: number;
  nextCursor: FindingListCursor | null;
}

/**
 * Findings attributed to one tracker. `total` is the facet count; the repair
 * buckets are disjoint and only cover open findings (not resolved or ignored):
 * failing > toVerify > inProgress.
 */
export interface FindingTrackerCounts {
  total: number;
  inProgress: number;
  toVerify: number;
  failing: number;
}

export interface FindingFilterCounts {
  byQueue: { all: number; active: number; resolved: number; ignored: number };
  bySeverity: Partial<Record<FindingSeverity, number>>;
  byStage: Partial<Record<FindingStage, number>>;
  byTracker: Partial<Record<FindingTracker, FindingTrackerCounts>>;
}

/** Read side of the Finding persistence port (queries/projections). */
export interface FindingQueryStore {
  getFinding(projectId: string, findingId: string): Promise<Finding | null>;
  listFindings(projectId: string, options?: FindingListOptions): Promise<FindingPage>;
  getFindingFilterCounts(projectId: string, filters?: FindingFilters): Promise<FindingFilterCounts>;
  getFindingStats(projectId: string, options: GetFindingStatsOptions): Promise<FindingStats>;
  /**
   * Return occurrence-scoped causal relations that are current for at least one
   * requested Finding. Historical revisions remain persisted but do not affect
   * the repair workspace's current role and grouping.
   */
  listCurrentCausalRelations(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingObservationRelation[]>;
  /** Return the full review-history trail for a finding, oldest first. */
  getReviewHistory(projectId: string, findingId: string): Promise<FindingReviewHistoryEntry[]>;
}

/** Write side of the Finding persistence port (commands/state changes). */
export interface FindingCommandStore {
  /** Persist all promoted observations and causal edges from one analysis atomically. */
  recordFindingAnalysis(projectId: string, input: RecordFindingAnalysisInput): Promise<Finding[]>;
  upsertFinding(projectId: string, input: UpsertFindingInput): Promise<Finding>;
  updateFinding(
    projectId: string,
    findingId: string,
    input: UpdateFindingInput,
  ): Promise<Finding | null>;
  /**
   * Append one review-history entry. Called by the store on every reviewStatus
   * or dismissalReason transition (user edit or automated recurrence-reopen).
   */
  appendReviewHistory(
    projectId: string,
    findingId: string,
    entry: Omit<FindingReviewHistoryEntry, 'id' | 'findingId'>,
  ): Promise<FindingReviewHistoryEntry>;
}

/**
 * Full Finding persistence port. Read-only callers should depend on
 * {@link FindingQueryStore} and write-only callers on
 * {@link FindingCommandStore}; a single concrete adapter implements both.
 */
export interface FindingStore extends FindingCommandStore, FindingQueryStore {}
