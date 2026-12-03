import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { EXECUTION_NODE_KINDS } from '../../trajectory/event-roles.js';
import { terminalClaim } from '../../trajectory/terminal-content.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector for the "claimed completion without verification" prose
 * (detection-layer replacement for the `goal-not-verified.ts` lexical leads:
 * `required_verification_unchecked` / `mutation_not_verified`).
 *
 * Whether a required verification step was actually owed, and whether a given
 * check satisfies it, is a semantic judgement — it cannot be closed from
 * structured fields. The rule layer therefore only attaches a neutral
 * `missing_step_wording` cue when the terminal claim asserts a positive outcome
 * and the trajectory shows no verification evidence ahead of it. It never emits
 * an observation, lead, category verdict, or score; review decides.
 */
export const missingStepCueDetector: DiagnosticDetector = {
  key: 'goal-not-verified',
  findingType: 'plan-step-omitted',
  reviewLens: 'plan-step-omitted',

  evaluate(ctx: DetectorContext): Observation[] {
    const { trajectory, env } = ctx;
    const terminal = terminalClaim(trajectory, env);
    if (!terminal.isPositiveOutcome || terminal.anchorEventIndex === null) return [];
    const finalEvent = trajectory.events[terminal.anchorEventIndex] ?? null;
    if (!finalEvent) return [];
    const finalSeq = finalEvent.sequence ?? Number.MAX_SAFE_INTEGER;

    const verificationEvidence = trajectory.events.some((event) => {
      if (event.sequence === null || event.sequence >= finalSeq) return false;
      if (!EXECUTION_NODE_KINDS.has(event.kind)) return false;
      if (event.isVerificationStep) return true;
      const text = eventEvidenceText(event);
      return text.length > 0 && env.lexicon.matches('verification', text);
    });
    if (verificationEvidence) return [];

    ctx.cue({
      marker: 'missing_step_wording',
      event: finalEvent,
      quote: terminal.text,
      payload: {
        positiveCompletionClaim: true,
        verificationEvidenceBeforeClaim: false,
      },
    });
    return [];
  },
};

function eventEvidenceText(event: DiagnosticTrajectoryEvent): string {
  return [event.title, event.content, event.toolResult, event.outputPreview]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ');
}
