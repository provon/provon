import { describe, expect, it } from 'vitest';
import {
  hashPersistedFindingId,
  hashFindingReviewHistoryId,
  hashFindingCausalRelationId,
} from './finding-ids.js';

/**
 * Contract tests for the public persisted identities of the finding family
 * (find / finding-rh / finding-cr). Observation fingerprints, cluster
 * fingerprints, and candidate identities are built near the diagnosis projection;
 * their fixed vectors live in derived.test.ts.
 */

describe('public persisted finding identities (frozen vectors)', () => {
  it('persisted finding id find (project + cluster fingerprint)', () => {
    expect(
      hashPersistedFindingId({
        projectId: 'proj-1',
        clusterFingerprint: 'finding-cluster:fp',
      }),
    ).toBe('dgfn29nuyf9viyo6g');
  });

  it('review-history row id finding-rh (timestamp absorbed as a millisecond string)', () => {
    expect(
      hashFindingReviewHistoryId({
        projectId: 'proj-1',
        findingId: 'find-1',
        reviewedAtMs: 1735689600000,
      }),
    ).toBe('dgrh0dpo8euwnuje8');
  });

  it('causal-relation row id finding-cr (root fingerprint first, symptom fingerprint second)', () => {
    expect(
      hashFindingCausalRelationId({
        projectId: 'proj-1',
        conversationId: 'conv-1',
        analysisRevision: 'analysis-rev-1',
        rootObservationFingerprint: 'root-fp',
        symptomObservationFingerprint: 'sym-fp',
      }),
    ).toBe('dgcr0d0zc5q2c33ad');
  });

  it('root / symptom order is not interchangeable in a causal relation', () => {
    const input = {
      projectId: 'proj-1',
      conversationId: 'conv-1',
      analysisRevision: 'analysis-rev-1',
      rootObservationFingerprint: 'root-fp',
      symptomObservationFingerprint: 'sym-fp',
    };
    expect(
      hashFindingCausalRelationId({
        ...input,
        rootObservationFingerprint: 'sym-fp',
        symptomObservationFingerprint: 'root-fp',
      }),
    ).not.toBe(hashFindingCausalRelationId(input));
  });
});
