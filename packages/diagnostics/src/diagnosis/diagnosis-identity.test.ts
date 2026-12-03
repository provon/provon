import { describe, expect, it } from 'vitest';
import {
  diagnosticEventFixture,
  diagnosticTrajectoryFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import { hashDiagnosisInput, hashReviewKey } from './diagnosis-identity.js';

describe('diagnosis identity', () => {
  const trajectory = diagnosticTrajectoryFixture([
    diagnosticEventFixture({
      eventId: 'goal',
      kind: 'user_message',
      content: 'Finish task',
      isGoal: true,
    }),
  ]);

  it('is stable for equal inputs and changes with diagnosis policy inputs', () => {
    const baseline = hashDiagnosisInput({ trajectory, options: {}, minScore: 0.25 });
    expect(hashDiagnosisInput({ trajectory, options: {}, minScore: 0.25 })).toBe(baseline);
    expect(hashDiagnosisInput({ trajectory, options: {}, minScore: 0.5 })).not.toBe(baseline);
    expect(
      hashDiagnosisInput({
        trajectory,
        options: { profile: 'reviewed-diagnosis', reviewerDiscoveryPolicy: 'whole_trajectory' },
        minScore: 0.25,
      }),
    ).not.toBe(baseline);
  });

  it('separates cache entries by model and schema version', () => {
    const baseline = hashReviewKey({
      diagnosisInputHash: 'hash',
      model: null,
      schemaVersion: 'v1',
      bundlePolicyVersion: 'review-v4',
    });
    expect(
      hashReviewKey({
        diagnosisInputHash: 'hash',
        model: 'judge',
        schemaVersion: 'v1',
        bundlePolicyVersion: 'review-v4',
      }),
    ).not.toBe(baseline);
    expect(
      hashReviewKey({
        diagnosisInputHash: 'hash',
        model: null,
        schemaVersion: 'v2',
        bundlePolicyVersion: 'review-v4',
      }),
    ).not.toBe(baseline);
  });

  it('invalidates the review cache when the bundle policy version changes', () => {
    // X4: a policy bump must not reuse a stale bundle; the key must include the
    // bundle policy version so equal input/model/schema do not collide across
    // policy versions.
    const baseline = hashReviewKey({
      diagnosisInputHash: 'hash',
      model: null,
      schemaVersion: 'v1',
      bundlePolicyVersion: 'review-v4',
    });
    expect(
      hashReviewKey({
        diagnosisInputHash: 'hash',
        model: null,
        schemaVersion: 'v1',
        bundlePolicyVersion: 'review-v5',
      }),
    ).not.toBe(baseline);
  });
});
