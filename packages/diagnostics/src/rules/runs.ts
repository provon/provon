import type { DiagnosticAnalysisOrigin } from './definitions.js';

/** One conversation diagnosis, independent of how it is scheduled or transported. */
export interface DiagnosticRuleRun {
  projectId: string;
  conversationId: string;
  ruleIds: string[];
  traceIds: string[];
  revision: string;
  activityWatermark: number;
  evidenceSnapshotRef: string;
  evidenceSnapshotRevision: string;
  origin: DiagnosticAnalysisOrigin;
  backfillId?: string;
}
