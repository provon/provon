import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (detection-layer downgrade for the "excessive turns" branch).
 *
 * "The agent kept taking steps past a high budget without reaching an answer" is
 * only a loop when the run demonstrably ended that way, and that tail verdict
 * (`confirmed_absent`) is a completion-state judgment the detection layer must not
 * hard-close into a finding (it anchors to the goal event and would double-report
 * alongside the sequence loop). It is still an objective, cheap marker worth
 * handing to review: a long trajectory with no terminal answer. Emitted as a
 * neutral cue only; never an observation, verdict, or score.
 */

const MIN_STEPS = 40;

export const excessiveTurnsCueDetector: DiagnosticDetector = {
  key: 'excessive-turns',
  findingType: 'repetition-no-progress',
  reviewLens: 'repetition-no-progress',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    if (trajectory.stepCount < MIN_STEPS) return [];
    // A run that did reach a terminal answer converged; a long-but-finished task
    // is never a loop.
    if (trajectory.finalAnswerEventIndex !== null) return [];

    const anchor = trajectory.events[0] ?? null;
    if (!anchor) return [];

    ctx.cue({
      marker: 'non_completion_wording',
      event: anchor,
      payload: {
        stepCount: trajectory.stepCount,
        terminalState: trajectory.terminalState,
      },
    });
    return [];
  },
};
