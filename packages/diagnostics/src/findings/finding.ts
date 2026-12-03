import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import type { FindingConversationOccurrence } from './occurrences.js';
import type {
  FindingDismissalReason,
  FindingResolutionStatus,
  FindingReviewStatus,
  FindingSeverity,
} from './types.js';

export interface FindingListItem {
  id: string;
  title: string;
  summary: string | null;
  confidence: number;
  categoryKey: string;
  admissionSource: 'deterministic' | 'model';
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  severity: FindingSeverity;
  reviewStatus: FindingReviewStatus;
  dismissalReason: FindingDismissalReason | null;
  resolutionStatus: FindingResolutionStatus;
  clusterFingerprint: string;
  fingerprintVersion: string;
  score: number;
  firstSeenAt: number;
  lastSeenAt: number;
  conversationOccurrences: FindingConversationOccurrence[];
  analysisRevision: string;
  reviewedAt: number | null;
  resolvedAt: number | null;
  regressedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface Finding extends FindingListItem {
  evidenceRefs: EvidenceReference[];
  metadata: Record<string, unknown>;
  diagnosticAnchor: EvidenceLocation | null;
  evidenceWindow: EvidenceWindow;
  evidenceSnapshotRevision: string | null;
  evidenceThroughMs: number;
}
