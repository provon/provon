import type { DiagnosticDetector } from '../index.js';
import { delegatedResponseFailedDetector } from './delegated-response-failed.js';
import { handoffResultCueDetector } from './handoff-result.js';

/**
 * Mechanical detectors for the capability-mismatch family (Wave 2).
 * Closed-observation detectors first; cue-only detectors after.
 *
 * The family reproduces the single baseline-confirmed chain — a resolved
 * subagent reply whose structured status is error — and downgrades every other
 * handoff shape (unfulfilled / ambiguous / prose-only) to neutral cues.
 */
export const capabilityMismatchDetectors: readonly DiagnosticDetector[] = [
  delegatedResponseFailedDetector,
  handoffResultCueDetector,
];
