import type { DiagnosticDetector } from '../index.js';
import { invalidStatePreconditionDetector } from './invalid-state-precondition.js';

/**
 * Mechanical detectors for the invalid-tool-precondition family.
 * Closed-observation detectors first; cue-only detectors after.
 */
export const invalidToolPreconditionDetectors: readonly DiagnosticDetector[] = [
  invalidStatePreconditionDetector,
];
