/**
 * Public identity barrel for the checks domain (`@provon/checks/identities`).
 *
 * Boundary rules:
 *   - only real cross-layer business factories are exported (API run-semantics
 *     family, persisted finding, and persistence-row identities);
 *   - the mixing primitives in `derived.ts` and `generated.ts` are internal
 *     implementation details consumed by checks source via relative paths;
 *     they are not re-exported here so the domain primitives cannot become a
 *     renamed generic toolkit;
 *   - rule, signal, cue, candidate / fingerprint, evidence fact, and work-item
 *     generated identities live in their nearby responsibility modules, which
 *     call the internal primitives directly.
 */
export {
  hashCheckRunJobId,
  hashCheckRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
  hashCheckBackfillRequestId,
  createCheckBackfillRequestKey,
  hashAnalysisRevisionKey,
  hashCheckRuleSetRevision,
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
