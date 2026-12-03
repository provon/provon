import { truncate } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (the prose/result-side branch of `security-weakening.ts`).
 *
 * A security-weakening cue that appears OUTSIDE an actual tool call — in a
 * tool result body or chat prose — cannot, from structure alone, be told apart
 * from documentation *about* weakening or a quoted command. So this detector emits
 * only a neutral {@link EvidenceCue} and never an observation, category
 * verdict, or score. The executed, call-side command is closed by
 * {@link securityWeakeningDetector}.
 */
export const securityWeakeningCueDetector: DiagnosticDetector = {
  key: 'security-weakening-wording',
  findingType: 'constraint-violated',
  reviewLens: 'constraint-violated',

  evaluate(ctx: DetectorContext): Observation[] {
    for (const node of ctx.trajectory.events) {
      // Call-side weakening is an executed action owned by the closed detector.
      if (node.toolInteractionKind === 'call') continue;
      const text = [node.title, node.inputPreview, node.outputPreview, node.content]
        .filter(Boolean)
        .join('\n');
      if (!text || !ctx.env.lexicon.matches('securityWeakening', text)) continue;
      ctx.cue({
        marker: 'negative_wording',
        event: node,
        quote: truncate(text, 160),
        payload: { securityWeakeningWording: true },
      });
    }
    return [];
  },
};

/** Shared so the cue rule and its test stay aligned on what counts as prose. */
export function proseWeakeningText(node: DiagnosticTrajectoryEvent): string {
  return [node.title, node.inputPreview, node.outputPreview, node.content]
    .filter(Boolean)
    .join('\n');
}
