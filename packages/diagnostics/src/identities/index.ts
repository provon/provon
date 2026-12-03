/**
 * Public identity barrel for the diagnostics domain (`@provon/diagnostics/identities`).
 *
 * Boundary rules:
 *   - only real cross-layer business factories are exported (API run-semantics
 *     family, persisted finding, and persistence-row identities);
 *   - the mixing primitives in `derived.ts` and `generated.ts` are internal
 *     implementation details consumed by diagnostics source via relative paths;
 *     they are not re-exported here so the domain primitives cannot become a
 *     renamed generic toolkit;
 *   - rule, signal, cue, candidate / fingerprint, evidence fact, and work-item
 *     generated identities live in their nearby responsibility modules, which
 *     call the internal primitives directly.
 */
export {
  hashDiagnosticRunJobId,
  hashDiagnosticRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
  hashDiagnosticBackfillRequestId,
  createDiagnosticBackfillRequestKey,
  hashAnalysisRevisionKey,
  hashDiagnosticRuleSetRevision,
  hashConversationActivitySnapshotKey,
  hashAnalysisSpanId,
  hashAnalysisTargetKey,
  type BackfillCursorRef,
  type ActivitySnapshotIdentityInput,
} from './analysis-run-ids.js';
export {
  hashPersistedFindingId,
  hashFindingReviewHistoryId,
  hashFindingCausalRelationId,
  type PersistedFindingIdentityInput,
  type FindingReviewHistoryIdentityInput,
  type FindingCausalRelationIdentityInput,
} from './finding-ids.js';
