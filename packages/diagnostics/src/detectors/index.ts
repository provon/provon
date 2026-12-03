/**
 * Deterministic detection layer (deterministic, zero-IO, no semantic adjudication).
 *
 * The pipeline answers "what objectively happened in the trace":
 *
 *   trajectory + ledger
 *     └─ DiagnosticDetector.evaluate(ctx)
 *          ├─ Observation[]   (only fully-closed objective facts)
 *          └─ ctx.cue(...)    (neutral, event-anchored EvidenceCue)
 *     └─ objective publication gates (precise evidence / terminal impact / recovered)
 *          ├─ published  → rule-path confirmed findings
 *          └─ withheld   → recorded, silent
 *     └─ cues → bundled for model review ONLY (never rule-path findings)
 *
 * Semantic adjudication (is it a defect, of which type, root cause, fix, score,
 * triage) lives in `../review` + `../diagnosis/causal` and is reached via
 * `review-bridge.ts`. The assembled detector registry ({@link diagnosticDetectors}) lives
 * alongside the taxonomy descriptors in `./catalog.js`.
 */
export type { CueMarker, EvidenceCue, EmitCueInput } from './cue.js';
export { CUE_MARKERS, buildCue, hashCueId } from './cue.js';

export type {
  Scalar,
  FieldRelation,
  StructuralAssertion,
  EventFieldAssertion,
  CardinalityAssertion,
  AssertionResult,
} from './assertion.js';
export {
  closeEventFieldAssertion,
  closeCardinalityAssertion,
  compareScalar,
  countMembers,
  eventStructuredValue,
} from './assertion.js';

export type { Observation, DetectedObservation, DetectionResult } from './observation.js';
export type { DetectorContext, DiagnosticDetector } from './detector.js';

export { buildObservation, type BuildObservationInput } from './observation-builder.js';

export { runDetectors } from './run-detectors.js';
export {
  publicationGateReason,
  terminalGateContext,
  type PublicationGateReason,
  type TerminalGateContext,
} from './publication-gates.js';
export { observationToSignal, cueReviewSignals } from './review-bridge.js';
