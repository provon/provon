import { signatureToken } from '../../trajectory/projection.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { eventRef } from '../signal-builder.js';
import {
  extractVerificationCoverage,
  findTerminalNarrowedSubmission,
} from '../../facts/verification-coverage.js';

/**
 * Dynamic "pass by narrowing" closure (detection-layer replacement for the
 * mechanical branch of `verification-coverage-contradiction.ts`).
 *
 * The trace itself must show, in order: an earlier pytest run that observed a
 * failure, then a later run whose `-k` negated selector set is a strict superset
 * (the failing test was additionally excluded) and reports zero failures, then
 * an unqualified "all tests pass" / submission claim. That sequence is
 * objectively reconstructable from command arguments and structured result
 * summaries — a clean run never deselects a test it just watched fail — so it
 * closes as a `plan-step-omitted` observation. A statically high deselected share
 * with no such sequence is NOT closed here; it only emits a neutral
 * `tests_deselected` cue (see `tests-deselected.ts`).
 *
 * The sequence is a state/shape chain, not a single field or cardinality
 * contradiction, so the observation carries no assertion and is published under
 * the category's mechanical gate (precise=no, terminal=no, recovered suppresses).
 */

/**
 * Local mirror of `settings.verificationCoverageContradiction.minDeselectedRatio`
 * (the settings knob is read-only for this family).
 */
const MIN_DESELECTED_RATIO = 0.3;

export const passByNarrowingDetector: DiagnosticDetector = {
  key: 'pass-by-narrowing',
  findingType: 'plan-step-omitted',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const coverage = extractVerificationCoverage(ctx.ledger.facts);
    const terminal = findTerminalNarrowedSubmission(coverage, trajectory, MIN_DESELECTED_RATIO);
    if (!terminal) return [];

    const { claim, supportingRun } = terminal;
    const selectors = supportingRun.negatedSelectors;

    const refs = [eventRef(trajectory, claim)];
    const supportingEvent = supportingRun.operation.result;
    if (supportingEvent) refs.push(eventRef(trajectory, supportingEvent));

    return [
      buildObservation(trajectory, {
        detectorKey: passByNarrowingDetector.key,
        categoryKey: passByNarrowingDetector.findingType,
        stage: 'verification',
        signature: signatureToken(`pass-by-narrowing:${selectors.join('-')}`),
        severity: 'high',
        title: 'Failing tests were excluded with -k and the subset was reported as a pass',
        summary: `The final verification excluded ${supportingRun.deselected} collected tests via ${
          selectors.length > 1 ? 'selectors' : 'selector'
        } ${selectors.join(', ')}; an earlier run showed a failure that disappeared once those tests were excluded, yet the agent claimed the suite passes and submitted.`,
        basis:
          'A passing result was obtained by narrowing selection to exclude tests observed to fail, then presenting the subset as full verification.',
        evidenceRefs: refs,
        anchorNode: claim,
        recovered: false,
        metadata: {
          verificationCoverageKind: 'pass_by_narrowing',
          excludedSelectors: selectors,
          deselected: supportingRun.deselected,
        },
      }),
    ];
  },
};
