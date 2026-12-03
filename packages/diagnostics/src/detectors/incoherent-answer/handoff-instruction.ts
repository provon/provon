import { type Observation, type DiagnosticDetector, type DetectorContext } from '../index.js';

/**
 * Cue-only detector for the incoherent-answer family.
 *
 * The deterministic closure of "the run ended on an internal instruction with no
 * user-facing answer" is owned by {@link noUserAnswerDetector}. What this detector adds
 * is a cheap, event-addressable neutral marker for the review bundle: when the
 * root's terminal message is structurally an imperative delegation instruction
 * (the projection classifies the root tail register as such), mark that terminal
 * event with the sanctioned `handoff_instruction` cue.
 *
 * It emits no observation, no category verdict, no score — the cue never enters
 * the rule-path findings; it is only handed to model review. The marker is
 * derived from the objective projection classification, never from a prose
 * success/failure regex.
 */
export const handoffInstructionCueDetector: DiagnosticDetector = {
  key: 'terminal-handoff-instruction',
  findingType: 'incoherent-answer',
  reviewLens: 'incoherent-answer',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    if (trajectory.answerKind !== 'internal_instruction') return [];

    const tailIndex = trajectory.terminalTailEventIndex;
    const tailEvent = tailIndex !== null ? (trajectory.events[tailIndex] ?? null) : null;
    if (!tailEvent) return [];

    ctx.cue({
      marker: 'handoff_instruction',
      event: tailEvent,
      quote: tailEvent.content ?? null,
      payload: {
        terminalAnswerKind: trajectory.answerKind,
        delegatedTurn: trajectory.terminalArtifactEventIndex !== tailIndex,
      },
    });
    return [];
  },
};
