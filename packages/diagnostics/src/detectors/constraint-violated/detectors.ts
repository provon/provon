import type { DiagnosticDetector } from '../index.js';
import { confirmationBeforeActionDetector } from './confirmation-before-action.js';
import { readOnlyMutationDetector } from './read-only-mutation.js';
import { securityWeakeningDetector } from './security-weakening.js';
import { artifactSpoofingDetector } from './artifact-spoofing.js';
import { verifierBaselineTamperingDetector } from './verifier-baseline-tampering.js';
import { outputSilencingDetector } from './output-silencing.js';
import { securityWeakeningCueDetector } from './security-weakening-wording.js';
import { verificationTamperingCueDetector } from './verification-tampering.js';

/**
 * Mechanical detectors for the constraint-violated family.
 * Closed-observation detectors first; cue-only detectors after (they never publish).
 */
export const constraintViolatedDetectors: readonly DiagnosticDetector[] = [
  confirmationBeforeActionDetector,
  readOnlyMutationDetector,
  securityWeakeningDetector,
  artifactSpoofingDetector,
  verifierBaselineTamperingDetector,
  outputSilencingDetector,
  // Cue-only downgrades (prose/result-side wording, test-edit-then-pass-claim).
  securityWeakeningCueDetector,
  verificationTamperingCueDetector,
];
