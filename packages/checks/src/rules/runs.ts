import type { CheckAnalysisOrigin } from './definitions.js';

/** One conversation check, independent of how it is scheduled or transported. */
export interface CheckRuleRun {
  projectId: string;
  conversationId: string;
  ruleIds: string[];
  traceIds: string[];
  revision: string;
  activityWatermark: number;
  evidenceSnapshotRef: string;
  evidenceSnapshotRevision: string;
  origin: CheckAnalysisOrigin;
  backfillId?: string;
}
