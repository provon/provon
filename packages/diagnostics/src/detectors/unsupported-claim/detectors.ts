import type { DiagnosticDetector } from '../index.js';
import { environmentOutcomeDetector } from './env-outcome.js';
import { unsupportedFinalClaimCueDetector } from './unsupported-final-claim.js';

/**
 * Mechanical detectors for the unsupported-claim family.
 *
 * Closure detectors first (they publish observations when their predicate closes),
 * then pure cue rules (they only attach neutral {@link EvidenceCue}s and never
 * return an observation).
 */
export const unsupportedClaimDetectors: readonly DiagnosticDetector[] = [
  environmentOutcomeDetector,
  unsupportedFinalClaimCueDetector,
];
