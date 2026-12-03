import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import type { FindingAttribution, FindingStage, FindingType } from '../taxonomy/finding-types.js';

export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_REVIEW_STATUSES = ['unreviewed', 'confirmed', 'dismissed'] as const;
export type FindingReviewStatus = (typeof FINDING_REVIEW_STATUSES)[number];

export const FINDING_DISMISSAL_REASONS = [
  'false_positive',
  'duplicate',
  'accepted_risk',
  'not_actionable',
  'other',
] as const;
export type FindingDismissalReason = (typeof FINDING_DISMISSAL_REASONS)[number];

export const FINDING_RESOLUTION_STATUSES = [
  'unresolved',
  'awaiting_verification',
  'resolved',
  'regressed',
] as const;
export type FindingResolutionStatus = (typeof FINDING_RESOLUTION_STATUSES)[number];

/** The role a candidate played in one conversation's diagnosis. */
export type FindingObservationRole = 'root' | 'symptom' | 'independent';

export interface FindingObservationRelationCandidate {
  rootObservationFingerprint: string;
  symptomObservationFingerprint: string;
  confidence: number;
}

export interface FindingObservationRelation extends FindingObservationRelationCandidate {
  conversationId: string;
  analysisRevision: string;
  rootFindingId: string;
  symptomFindingId: string;
}

export interface FindingReviewHistoryEntry {
  id: string;
  findingId: string;
  reviewStatus: FindingReviewStatus;
  dismissalReason: FindingDismissalReason | null;
  note: string | null;
  reviewedAt: number;
}

export const FINDING_CLUSTER_FINGERPRINT_VERSION = 'finding-cluster-v1';

export type ConversationDiagnosisOutcome = 'success' | 'failed' | 'degraded' | 'unknown';

/** The publication status a projected finding carries. Rejected/withheld signals
 *  never project to a finding, so only these two appear here. `lead` findings
 *  are credible-but-unclosed and rendered in a separate non-scored tier. */
export type FindingStatus = 'confirmed' | 'lead';

/** A published diagnostic observation scoped to one conversation. */
export interface FindingCandidate {
  id: string;
  severity: FindingSeverity;
  score: number;
  confidence: number;
  title: string;
  summary: string | null;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  rootCauseLocation?: EvidenceLocation | null;
  categoryKey: FindingType;
  stage: FindingStage;
  attribution: FindingAttribution;
  signalSignature: string;
  clusterFingerprint: string;
  observationFingerprint: string;
  observationRole: FindingObservationRole;
  evidence: EvidenceReference[];
  window: EvidenceWindow;
  metadata: Record<string, unknown>;
  /** Authoritative diagnosis status: a confirmed finding, or an unclosed lead. */
  status: FindingStatus;
  /**
   * Independent display ordering among confirmed findings (0 = highest). Leads
   * carry -1. This is a pure presentation rank, not a publication state — it
   * never affects publication, scoring, or grouping.
   */
  displayRank: number;
  admissionSource: 'deterministic' | 'model';
}
