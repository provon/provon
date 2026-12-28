import type { CheckDetector } from '../index.js';
import { noUserAnswerDetector } from './no-user-answer.js';
import { terminalTextDegradationDetector } from './terminal-text-degradation.js';
import { handoffInstructionCueDetector } from './handoff-instruction.js';

/**
 * Mechanical detectors for the incoherent-answer family.
 * Closed-observation detectors first; cue-only detectors after.
 */
export const incoherentAnswerDetectors: readonly CheckDetector[] = [
  noUserAnswerDetector,
  terminalTextDegradationDetector,
  handoffInstructionCueDetector,
];
