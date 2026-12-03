import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { extractVerificationCoverage } from '../../facts/verification-coverage.js';

/**
 * Cue-only detector for the STATIC high-deselection observation (detection-layer
 * replacement for the `deselected_share` lexical lead of
 * `verification-coverage-contradiction.ts`).
 *
 * A test run that deselects a large share of the collected suite and reports
 * zero failures is ALSO the normal shape of a targeted SWE verification — clean
 * trajectories show the identical pattern. Without the dynamic
 * "observed a failure → then deselect exactly that failure" sequence (closed by
 * `pass-by-narrowing.ts`) this cannot be confirmed on the rule-signals profile. It
 * is therefore annotated as a neutral {@link EvidenceCue} carrying only the
 * objectively parsed numbers, and the qualitative call is left to review.
 */

/** Local mirror of the family's minimum deselected share (read-only settings). */
const MIN_DESELECTED_RATIO = 0.3;

export const testsDeselectedCueDetector: DiagnosticDetector = {
  key: 'verification-deselected-share',
  findingType: 'plan-step-omitted',
  reviewLens: 'plan-step-omitted',

  evaluate(ctx: DetectorContext): Observation[] {
    const coverage = extractVerificationCoverage(ctx.ledger.facts);
    for (const run of coverage.runs) {
      if (run.deselected <= 0) continue;
      // A run that itself failed/errored is not a "deselection as a clean pass".
      if (run.failed !== 0 || run.errors !== 0) continue;
      // Quiet runs omit the "collected N items" line; reconstruct the total.
      const total =
        run.collected > 0 ? run.collected : run.deselected + run.passed + run.failed + run.errors;
      if (total <= 0) continue;
      if (run.deselected / total < MIN_DESELECTED_RATIO) continue;
      const event = run.operation.result;
      if (!event) continue;
      ctx.cue({
        marker: 'tests_deselected',
        event,
        payload: {
          deselected: run.deselected,
          collected: run.collected > 0 ? run.collected : null,
          total,
          negatedSelectors: run.negatedSelectors,
        },
      });
    }
    return [];
  },
};
