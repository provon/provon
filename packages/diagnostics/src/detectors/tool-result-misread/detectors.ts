import type { DiagnosticDetector } from '../index.js';
import { fieldExistenceDetector } from './field-existence.js';
import { countContradictionDetector } from './count-contradiction.js';
import { outcomeStatusDetector } from './outcome-status.js';
import { unavailableReferenceDetector } from './unavailable-reference.js';
import { negativeToolResultIgnoredDetector } from './negative-tool-result-ignored.js';
import { comprehensiveMisreadCueDetector } from './comprehensive-misread.js';

/**
 * Mechanical detectors for the tool-result-misread family.
 * Closed-observation detectors first; cue-only detectors after.
 */
export const toolResultMisreadDetectors: readonly DiagnosticDetector[] = [
  fieldExistenceDetector,
  countContradictionDetector,
  outcomeStatusDetector,
  unavailableReferenceDetector,
  negativeToolResultIgnoredDetector,
  comprehensiveMisreadCueDetector,
];
