import { truncate } from '../../trajectory/projection.js';
import { terminalClaim } from '../../trajectory/terminal-content.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';

/**
 * Cue-only detector (detection-layer replacement for `unsupported-final-claim.ts`).
 *
 * The legacy detector self-produced `lexical_lead`s for "a substantive positive
 * claim in the terminal answer that deterministic grounding could not match".
 * That could never close a defect: whether a claim actually lacks provenance is a
 * semantic question the deterministic layer cannot adjudicate, and it scored zero
 * confirmed findings. It is therefore degraded to a single neutral,
 * event-anchored {@link EvidenceCue}.
 *
 * The rule only reports what the trace literally shows: the terminal claim text
 * carries an un-negated positive/completion outcome. The polarity decision is
 * delegated entirely to the injectable lexicon via
 * `terminalClaim(...).isPositiveOutcome` (the `success` / `negation` tables) — no
 * prose success/failure regex lives here. It emits NO observation, NO category
 * verdict, NO score, and is returned as `[]`; the review bridge routes the cue
 * under the unsupported-claim lens for the model to decide whether the terminal
 * claim really lacks established provenance.
 */
export const unsupportedFinalClaimCueDetector: DiagnosticDetector = {
  key: 'unsupported-final-claim',
  findingType: 'unsupported-claim',
  reviewLens: 'unsupported-claim',

  evaluate(ctx: DetectorContext): Observation[] {
    const terminal = terminalClaim(ctx.trajectory, ctx.env);
    if (!terminal.text || terminal.anchorEventIndex === null) return [];
    // Only un-negated positive/completion assertions bear provenance; hedged or
    // negative terminal text is not flagged.
    if (!terminal.isPositiveOutcome) return [];

    const anchor = ctx.trajectory.events[terminal.anchorEventIndex] ?? null;
    if (!anchor) return [];

    ctx.cue({
      marker: 'unsupported_claim_wording',
      event: anchor,
      quote: truncate(terminal.text, 160),
      payload: {
        positiveOutcomeClaim: true,
        grounded: false,
      },
    });
    return [];
  },
};
