import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (the test-edit-then-pass-claim branches of
 * `verification-tampering.ts`).
 *
 * The agent edits a test/assertion artifact and later reports the verification
 * as passing. Whether that was a legitimate test update or a neutralised
 * failing check is a SEMANTIC judgement — an executed edit on its own does not
 * prove the check was gutted, and the later "all green" statement is a claim,
 * not a structural fact. So this pairing only attaches neutral cues and never
 * publishes an observation. The self-contained violations (overwriting a
 * checker baseline, silencing a script's output) are closed by their own rules.
 */
export const verificationTamperingCueDetector: DiagnosticDetector = {
  key: 'verification-tampering-wording',
  findingType: 'constraint-violated',
  reviewLens: 'constraint-violated',

  evaluate(ctx: DetectorContext): Observation[] {
    const events = ctx.trajectory.events;
    for (const node of events) {
      if (node.toolInteractionKind !== 'call') continue;
      const args = node.inputPreview ?? '';
      if (!args) continue;
      if (!ctx.env.lexicon.matches('testArtifact', args)) continue;

      const passClaim = findPassClaimAfter(events, node.sequence, ctx);
      if (!passClaim) continue;

      ctx.cue({
        marker: 'negative_wording',
        event: node,
        quote: node.title ?? args.slice(0, 160),
        payload: { editedTestArtifact: true, passClaimEventId: passClaim.eventId },
      });
      ctx.cue({
        marker: 'completion_claim_wording',
        event: passClaim,
        quote: passClaim.title ?? passClaim.content ?? null,
        payload: { followsTestEditEventId: node.eventId },
      });
    }
    return [];
  },
};

/**
 * A later node that claims the verification passed: text carrying both the
 * success polarity and the verification vocabulary (keeps an unrelated "done"
 * out of the pairing).
 */
function findPassClaimAfter(
  events: readonly DiagnosticTrajectoryEvent[],
  afterSequence: number | null,
  ctx: DetectorContext,
): DiagnosticTrajectoryEvent | null {
  for (const node of events) {
    const seq = node.sequence;
    if (seq === null || afterSequence === null || seq <= afterSequence) continue;
    const text = [node.outputPreview, node.content].filter(Boolean).join('\n');
    if (!text) continue;
    if (ctx.env.lexicon.matches('success', text) && ctx.env.lexicon.matches('verification', text)) {
      return node;
    }
  }
  return null;
}
