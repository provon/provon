import { describe, expect, it } from 'vitest';
import { checkEventFixture, checkTrajectoryFixture } from '../__fixtures__/check-trajectory.js';
import { hashCheckInput, hashReviewKey } from './check-identity.js';

describe('check identity', () => {
  const trajectory = checkTrajectoryFixture([
    checkEventFixture({
      eventId: 'goal',
      kind: 'user_message',
      content: 'Finish task',
      isGoal: true,
    }),
  ]);

  it('is stable for equal inputs and changes with check policy inputs', () => {
    const baseline = hashCheckInput({ trajectory, options: {}, minScore: 0.25 });
    expect(hashCheckInput({ trajectory, options: {}, minScore: 0.25 })).toBe(baseline);
    expect(hashCheckInput({ trajectory, options: {}, minScore: 0.5 })).not.toBe(baseline);
    expect(
      hashCheckInput({
        trajectory,
        options: { profile: 'reviewed-check', reviewerDiscoveryPolicy: 'whole_trajectory' },
        minScore: 0.25,
      }),
    ).not.toBe(baseline);
  });

  it('separates cache entries by model and schema version', () => {
    const baseline = hashReviewKey({
      checkInputHash: 'hash',
      model: 'auto',
      schemaVersion: 'v1',
      bundlePolicyVersion: 'review-v4',
    });
    expect(
      hashReviewKey({
        checkInputHash: 'hash',
        model: 'judge',
        schemaVersion: 'v1',
        bundlePolicyVersion: 'review-v4',
      }),
    ).not.toBe(baseline);
    expect(
      hashReviewKey({
        checkInputHash: 'hash',
        model: 'auto',
        schemaVersion: 'v2',
        bundlePolicyVersion: 'review-v4',
      }),
    ).not.toBe(baseline);
  });

  it('hashes unpinned and auto review models identically', () => {
    const unpinned = hashCheckInput({ trajectory, options: {}, minScore: 0.25 });
    for (const reviewModel of [null, 'auto', ' AUTO ', '  ']) {
      expect(hashCheckInput({ trajectory, options: { reviewModel }, minScore: 0.25 })).toBe(
        unpinned,
      );
    }
    expect(
      hashCheckInput({
        trajectory,
        options: { reviewModel: 'frontier-judge' },
        minScore: 0.25,
      }),
    ).not.toBe(unpinned);
  });

  it('invalidates the review cache when the bundle policy version changes', () => {
    // X4: a policy bump must not reuse a stale bundle; the key must include the
    // bundle policy version so equal input/model/schema do not collide across
    // policy versions.
    const baseline = hashReviewKey({
      checkInputHash: 'hash',
      model: 'auto',
      schemaVersion: 'v1',
      bundlePolicyVersion: 'review-v4',
    });
    expect(
      hashReviewKey({
        checkInputHash: 'hash',
        model: 'auto',
        schemaVersion: 'v1',
        bundlePolicyVersion: 'review-v5',
      }),
    ).not.toBe(baseline);
  });
});
