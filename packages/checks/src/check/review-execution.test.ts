import { describe, expect, it } from 'vitest';
import { executeReview } from './review-execution.js';
import { noopReviewCache } from './review-cache.js';
import { builtinCheckCatalog } from '../detectors/catalog.js';
import { createMockSignalReviewer, type MockReviewMode } from '../__mocks__/signal-reviewer.js';
import {
  buildReviewExecutionInput,
  planStepTrajectory,
  reclassifyTrajectory,
} from '../__fixtures__/review-execution.js';
import type { ReviewOutput } from '../review/review-response.js';
import type { SignalReviewer } from '../review/schema.js';
import type { EvaluatedSignal } from '../signals/types.js';

type Coverage = 'none' | 'rule_candidates';

/** Read the review telemetry block a published assessment carries. */
function reviewMeta(assessment: EvaluatedSignal): Record<string, unknown> {
  return (assessment.signal.metadata.review ?? {}) as Record<string, unknown>;
}

/**
 * Build a real prepared conversation for the given trajectory, then run the
 * review execution with a fixed reviewer. The review-required assessment is
 * captured before the stage so tests can observe its in-place mutation.
 */
async function stageFor(
  trajectory: ReturnType<typeof planStepTrajectory>,
  reviewer: SignalReviewer | null,
  coverage: Coverage = 'rule_candidates',
) {
  const built = await buildReviewExecutionInput({ trajectory });
  const target = built.candidates.find((assessment) => assessment.pendingReview === true)!;
  const result = await executeReview({
    candidates: built.candidates,
    catalog: builtinCheckCatalog,
    trajectory: built.trajectory,
    options: {
      env: built.env,
      profile: coverage === 'none' ? 'rule-signals' : 'reviewed-check',
    },
    checkInputHash: 'test-hash',
    deps: { reviewer, reviewContext: undefined, reviewCache: noopReviewCache },
    env: built.env,
  });
  return { result, target };
}

function mock(mode: MockReviewMode): SignalReviewer {
  return createMockSignalReviewer({ mode });
}

describe('executeReview: coverage and reviewer availability', () => {
  it('makes no model call under coverage none and leaves the candidate untouched', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), mock('confirm-all'), 'none');

    expect(result.usedModelReview).toBe(false);
    expect(result.reviewerRefs).toEqual([]);
    expect(result.audit.candidatesSentToReview).toBe(0);
    // The none -> model_review_unavailable withhold is applied upstream in check;
    // the stage itself does not review under none, so the candidate stays flagged
    // pending review with its provisional disposition.
    expect(target.pendingReview).toBe(true);
    expect(target.decision).toMatchObject({ status: 'lead', reason: 'review_inconclusive' });
  });

  it('keeps a corroborated lead pending when no reviewer is wired', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), null);

    expect(result.usedModelReview).toBe(false);
    expect(result.reviewError).toBe('model_review_unavailable');
    expect(target.decision).toMatchObject({
      status: 'withheld',
      reason: 'model_review_unavailable',
    });
  });

  it('keeps a corroborated lead pending when the reviewer throws', async () => {
    const throwing: SignalReviewer = {
      async evaluate(): Promise<ReviewOutput> {
        throw new Error('gateway down');
      },
    };
    const { result, target } = await stageFor(reclassifyTrajectory(), throwing);

    expect(result.reviewError).toBe('gateway down');
    expect(target.decision).toMatchObject({
      status: 'withheld',
      reason: 'model_review_error',
    });
  });
});

describe('executeReview: review model route', () => {
  it('resolves an unpinned review model to Auto Router before calling the reviewer', async () => {
    const built = await buildReviewExecutionInput({ trajectory: reclassifyTrajectory() });
    const seen: string[] = [];
    const inner = mock('confirm-all');
    const reviewer: SignalReviewer = {
      evaluate(input, context) {
        seen.push(input.model);
        return inner.evaluate(input, context);
      },
    };
    await executeReview({
      candidates: built.candidates,
      catalog: builtinCheckCatalog,
      trajectory: built.trajectory,
      options: { env: built.env, profile: 'reviewed-check' },
      checkInputHash: 'test-hash',
      deps: { reviewer, reviewContext: undefined, reviewCache: noopReviewCache },
      env: built.env,
    });

    expect(seen).toEqual(['auto']);
  });

  it('trims and forwards a pinned review model', async () => {
    const built = await buildReviewExecutionInput({ trajectory: reclassifyTrajectory() });
    const seen: string[] = [];
    const inner = mock('confirm-all');
    const reviewer: SignalReviewer = {
      evaluate(input, context) {
        seen.push(input.model);
        return inner.evaluate(input, context);
      },
    };
    await executeReview({
      candidates: built.candidates,
      catalog: builtinCheckCatalog,
      trajectory: built.trajectory,
      options: { env: built.env, profile: 'reviewed-check', reviewModel: '  frontier-judge  ' },
      checkInputHash: 'test-hash',
      deps: { reviewer, reviewContext: undefined, reviewCache: noopReviewCache },
      env: built.env,
    });

    expect(seen).toEqual(['frontier-judge']);
  });
});

describe('executeReview: verdict application', () => {
  it('publishes a confirmed verdict while preserving the detector category', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), mock('confirm-all'));

    expect(result.usedModelReview).toBe(true);
    expect(result.reviewerRefs).toContain('mock');
    expect(result.reviewError).toBeNull();
    expect(result.reviewAbstentions).toBe(0);
    expect(target.decision).toEqual({ status: 'confirmed', source: 'review' });
    expect(result.audit.accepted).toBe(1);

    const review = reviewMeta(target);
    expect(review.reclassified).toBe(false);
    expect(review.originalCategoryKey).toBe('tool-result-misread');
    expect(review.finalCategoryKey).toBe('tool-result-misread');
  });

  it('records a dismissed verdict as a rejected terminal state', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), mock('reject-all'));

    expect(target.decision).toMatchObject({
      status: 'rejected',
      reason: 'model_review_dismissed',
    });
    expect(result.audit.rejected).toBe(1);
  });

  it('withholds an inconclusive verdict as model_review_inconclusive and counts an abstention', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), mock('abstain-all'));

    expect(target.decision).toMatchObject({
      status: 'withheld',
      reason: 'model_review_inconclusive',
    });
    expect(result.reviewAbstentions).toBe(1);
    expect(result.audit.abstained).toBe(1);
  });
});

describe('executeReview: reclassification', () => {
  it('moves a legal reclassification to the admitted category identity', async () => {
    const { result, target } = await stageFor(reclassifyTrajectory(), mock('reclassify-all'));

    expect(result.usedModelReview).toBe(true);
    expect(target.decision).toEqual({ status: 'confirmed', source: 'review' });
    expect(target.signal.categoryKey).toBe('invalid-tool-precondition');
    expect(target.signal.signalSignature).toContain('invalid-tool-precondition');
    expect(result.audit.accepted).toBe(1);

    const review = reviewMeta(target);
    expect(review.reclassified).toBe(true);
    expect(review.originalCategoryKey).toBe('tool-result-misread');
    expect(review.finalCategoryKey).toBe('invalid-tool-precondition');
  });

  it('gives the reclassified signal a different fingerprint from the confirmed path', async () => {
    const reclassified = await stageFor(reclassifyTrajectory(), mock('reclassify-all'));
    const confirmed = await stageFor(reclassifyTrajectory(), mock('confirm-all'));

    expect(confirmed.target.signal.categoryKey).toBe('tool-result-misread');
    expect(reclassified.target.signal.signalSignature).not.toBe(
      confirmed.target.signal.signalSignature,
    );
  });

  it('keeps the confirmed fingerprint identical to the deterministic (never) baseline', async () => {
    const confirmed = await stageFor(reclassifyTrajectory(), mock('confirm-all'));
    const baseline = await buildReviewExecutionInput({ trajectory: reclassifyTrajectory() });
    const baseTarget = baseline.candidates.find((a) => a.pendingReview === true)!;

    expect(confirmed.target.signal.categoryKey).toBe(baseTarget.signal.categoryKey);
    expect(confirmed.target.signal.signalSignature).toBe(baseTarget.signal.signalSignature);
  });
});

describe('executeReview: evidence closure reconciliation', () => {
  it('withholds a closure-failed candidate once while accepting the clean candidate', async () => {
    const built = await buildReviewExecutionInput({ trajectory: reclassifyTrajectory() });
    const closedSignal = built.candidates.find((a) => a.pendingReview === true)!.signal;
    const ghostSignal: typeof closedSignal = {
      ...closedSignal,
      id: 'sig-ghost',
      evidenceRefs: [
        {
          eventId: 'does-not-exist',
          traceId: null,
          spanId: null,
          stepIndex: 999,
          source: 'derived',
        },
      ],
      relatedEventIds: [],
    };
    const candidates: EvaluatedSignal[] = [
      {
        signal: closedSignal,
        decision: { status: 'lead', reason: 'review_inconclusive' },
        observationRole: 'independent',
        rootSignalId: null,
        pendingReview: true,
      },
      {
        signal: ghostSignal,
        decision: { status: 'lead', reason: 'review_inconclusive' },
        observationRole: 'independent',
        rootSignalId: null,
        pendingReview: true,
      },
    ];

    const result = await executeReview({
      candidates,
      catalog: builtinCheckCatalog,
      trajectory: built.trajectory,
      options: { env: built.env, profile: 'reviewed-check' },
      checkInputHash: 'test-hash',
      deps: {
        reviewer: mock('confirm-all'),
        reviewContext: undefined,
        reviewCache: noopReviewCache,
      },
      env: built.env,
    });

    expect(result.audit.candidatesSentToReview).toBe(1);
    expect(result.audit.accepted).toBe(1);
    expect(result.audit.abstained).toBe(1);
    expect(result.audit.rejected).toBe(0);
    expect(candidates[1]!.decision).toMatchObject({
      status: 'withheld',
      reason: 'proof_not_closed',
    });
  });
});
