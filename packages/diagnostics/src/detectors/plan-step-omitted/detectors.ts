import type { DiagnosticDetector } from '../index.js';
import { passByNarrowingDetector } from './pass-by-narrowing.js';
import { testsDeselectedCueDetector } from './tests-deselected.js';
import { missingStepCueDetector } from './missing-step.js';

/**
 * Mechanical detectors for the plan-step-omitted family.
 *
 * Closed-observation detectors first, then pure-cue detectors:
 *  - {@link passByNarrowingDetector}: the dynamic fail → `-k` deselect → all-green
 *    sequence closes as a confirmed observation (the single confirmed case).
 *  - {@link testsDeselectedCueDetector}: static high deselection share, cue only.
 *  - {@link missingStepCueDetector}: "claimed completion without verification" prose,
 *    cue only.
 *
 * The old delegated-lifecycle lead semantics (46 lexical leads) are NOT
 * re-observed here: whether a delegated step was truly owed is semantic and is
 * left to review.
 */
export const planStepOmittedDetectors: readonly DiagnosticDetector[] = [
  passByNarrowingDetector,
  testsDeselectedCueDetector,
  missingStepCueDetector,
];
