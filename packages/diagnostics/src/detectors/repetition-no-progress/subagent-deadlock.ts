import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { isInvokeAgentSpan } from '../../trajectory/event-roles.js';
import { participantName } from '../signal-builder.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (detection-layer downgrade for the subagent-deadlock branch).
 *
 * "The coordinating agent invoked the same delegated task on one subagent
 * repeatedly and no response resolved" relied on delegation attribution and a
 * lexicon-derived task-term signature to close. That attribution is a review-
 * grade judgment, so the detection layer only marks the objective repetition
 * pattern — repeated invocations of one subagent — as a neutral cue and lets the
 * model decide whether it is a deadlock. Never an observation, verdict, or score.
 */

const MIN_DEADLOCK_REPETITIONS = 3;

export const subagentDeadlockCueDetector: DiagnosticDetector = {
  key: 'subagent-deadlock',
  findingType: 'repetition-no-progress',
  reviewLens: 'repetition-no-progress',

  evaluate(ctx: DetectorContext): Observation[] {
    const byTarget = new Map<string, DiagnosticTrajectoryEvent[]>();
    for (const event of ctx.trajectory.events) {
      if (!isInvokeAgentSpan(event)) continue;
      const target = participantName(event);
      if (!target) continue;
      byTarget.set(target, [...(byTarget.get(target) ?? []), event]);
    }

    for (const [target, invokes] of byTarget) {
      if (invokes.length < MIN_DEADLOCK_REPETITIONS) continue;
      // Anchor the cue on the final repeated invocation.
      const last = invokes[invokes.length - 1]!;
      ctx.cue({
        marker: 'handoff_result_unclear',
        event: last,
        payload: { participant: target, invocationCount: invokes.length },
      });
    }
    return [];
  },
};
