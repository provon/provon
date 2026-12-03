import type { DiagnosticDetector } from '../index.js';
import { repeatedIdenticalOperationDetector } from './repeated-identical-operation.js';
import { repeatedFailedToolUseDetector } from './repeated-failed-tool-use.js';
import { excessiveTurnsCueDetector } from './excessive-turns.js';
import { subagentDeadlockCueDetector } from './subagent-deadlock.js';

/**
 * Mechanical detectors for the repetition-no-progress family.
 * Closed-observation detectors first; cue-only detectors after.
 */
export const repetitionNoProgressDetectors: readonly DiagnosticDetector[] = [
  repeatedIdenticalOperationDetector,
  repeatedFailedToolUseDetector,
  excessiveTurnsCueDetector,
  subagentDeadlockCueDetector,
];
