import type { DiagnosticDetector } from '../index.js';
import { providerPolicyBlockDetector } from './provider-policy-block.js';
import { guardrailWordingCueDetector } from './guardrail-wording.js';

/**
 * Mechanical detectors for the safety-policy-block family.
 * Closed-observation detectors first; cue-only detectors after.
 */
export const safetyPolicyBlockDetectors: readonly DiagnosticDetector[] = [
  providerPolicyBlockDetector,
  guardrailWordingCueDetector,
];
