/**
 * Public cross-layer persisted identities of the finding family.
 *
 * Observation fingerprints, cluster fingerprints, and candidate identities are
 * held near the diagnosis projection (`../diagnosis/finding-candidates/projection.ts`).
 * This file keeps only the three identities consumed remotely by the application
 * layer and persistence adapters: persisted finding, review-history row, and
 * causal-relation row. Formulas remain owned by the diagnostics domain; callers
 * supply only business parts.
 */
import { hashDiagnosticsId } from './derived.js';

/** Input for a persisted finding identity. */
export interface PersistedFindingIdentityInput {
  readonly projectId: string;
  readonly clusterFingerprint: string;
}

/** Persisted finding identity (prefix `find`), called by the API application service before storage. */
export function hashPersistedFindingId(input: PersistedFindingIdentityInput): string {
  return hashDiagnosticsId('dgfn', [input.projectId, input.clusterFingerprint]);
}

/** Input for a review-history row identity. */
export interface FindingReviewHistoryIdentityInput {
  readonly projectId: string;
  readonly findingId: string;
  readonly reviewedAtMs: number;
}

/** Review-history row identity (prefix `finding-rh`); the timestamp is absorbed as a millisecond string part. */
export function hashFindingReviewHistoryId(input: FindingReviewHistoryIdentityInput): string {
  return hashDiagnosticsId('dgrh', [input.projectId, input.findingId, String(input.reviewedAtMs)]);
}

/** Input for a causal-relation row identity. */
export interface FindingCausalRelationIdentityInput {
  readonly projectId: string;
  readonly conversationId: string;
  readonly analysisRevision: string;
  readonly rootObservationFingerprint: string;
  readonly symptomObservationFingerprint: string;
}

/** Observation causal-relation row identity (prefix `finding-cr`). */
export function hashFindingCausalRelationId(input: FindingCausalRelationIdentityInput): string {
  return hashDiagnosticsId('dgcr', [
    input.projectId,
    input.conversationId,
    input.analysisRevision,
    input.rootObservationFingerprint,
    input.symptomObservationFingerprint,
  ]);
}
