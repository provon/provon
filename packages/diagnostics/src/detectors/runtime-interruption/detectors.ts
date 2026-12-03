import type { DiagnosticDetector } from '../index.js';
import { runtimeErrorDetector } from './runtime-error.js';

/**
 * Mechanical detectors for the runtime-interruption family.
 *
 * Structurally closed runtime errors / budget cut-offs (span status/kind = error,
 * or the deterministic limit-reached marker), recovered-labelled and gated by the
 * precise-evidence / terminal-impact / recovered objective gates. No cue-only rule:
 * the old detector emitted only mechanical predicates, so nothing lexical remains
 * to downgrade.
 */
export const runtimeInterruptionDetectors: readonly DiagnosticDetector[] = [runtimeErrorDetector];
