import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { terminalClaim } from '../../trajectory/terminal-content.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (detection-layer replacement for `comprehensive-misread-lead.ts`).
 *
 * The old catch-all detector already self-classified as a `lexical_lead` (it
 * could not close anything): "a positive completion claim sits on top of the most
 * recent negative/errored/empty tool result". That pairing is an objective,
 * cheap-to-compute MARKER worth handing to the model, but it is not a closed
 * defect — a negative result can be benign or reconciled. So this detector now emits
 * only neutral {@link EvidenceCue}s and never an observation, a lead, a category
 * verdict, or a score. The review bridge routes the cues under the tool-result-
 * misread lens for the model to adjudicate.
 */
export const comprehensiveMisreadCueDetector: DiagnosticDetector = {
  key: 'comprehensive-misread-lead',
  findingType: 'tool-result-misread',
  reviewLens: 'tool-result-misread',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    const terminal = terminalClaim(trajectory, ctx.env);
    if (!terminal.isPositiveOutcome) return [];
    const finalIdx = terminal.anchorEventIndex;
    if (finalIdx === null) return [];

    const offending = lastNegativeResultBefore(trajectory.events, finalIdx);
    if (!offending) return [];

    const claimEvent = trajectory.events[finalIdx] ?? null;

    // Objective marker on the unresolved negative result.
    ctx.cue({
      marker: 'negative_wording',
      event: offending,
      quote: offending.title ?? null,
      payload: {
        precedesPositiveCompletionClaim: true,
        toolName: offending.toolName,
        status: offending.status,
      },
    });
    // Objective marker on the positive completion claim.
    if (claimEvent) {
      ctx.cue({
        marker: 'completion_claim_wording',
        event: claimEvent,
        quote: claimEvent.title ?? claimEvent.content ?? null,
        payload: { afterNegativeResultEventId: offending.eventId },
      });
    }
    return [];
  },
};

function lastNegativeResultBefore(
  events: readonly DiagnosticTrajectoryEvent[],
  finalIdx: number,
): DiagnosticTrajectoryEvent | null {
  for (let i = finalIdx - 1; i >= 0; i -= 1) {
    const node = events[i];
    if (!node) continue;
    if (!node.toolName) continue;
    if (node.status === 'error' || node.status === 'empty' || node.isNegativeResult) return node;
  }
  return null;
}
