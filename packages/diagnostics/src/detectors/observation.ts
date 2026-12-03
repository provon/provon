import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import type { DiagnosticEvidenceRef } from '../trajectory/model.js';
import type { FindingAttribution, FindingStage, FindingType } from '../taxonomy/finding-types.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import type { FindingSeverity } from '../findings/types.js';
import type { StructuralAssertion } from './assertion.js';
import type { EvidenceCue } from './cue.js';
import type { PublicationGateReason } from './publication-gates.js';

/**
 * A mechanically CLOSED, neutral observation produced by the deterministic
 * detection layer.
 *
 * An observation is emitted only when a detector's predicate fully closes against
 * the trace's shape / state fields / structured values (fail-closed: anything
 * that cannot be objectively resolved results in silence, optionally accompanied
 * by neutral {@link EvidenceCue}s). It is the detection layer's answer to "what
 * objectively happened in the trace" — never "is this a defect and why / how do
 * we fix it".
 *
 * Deliberately absent relative to the old signal-phase `DiagnosticSignal`:
 *  - no numeric `score` / `confidence` (review-stage ordering only);
 *  - no `severity` adjudication beyond the type's static default;
 *  - no `rootCauseLocation` / remediation hint / tool-lifecycle handoff /
 *    cross-conversation aggregation key (presentation & triage concerns);
 *  - no causal `causedBy` propagation (causal adjudication is review-stage).
 *
 * The two objective precision guards — terminal impact and recovery — are kept,
 * but expressed as data: {@link Observation.recovered} plus the evidence anchors,
 * evaluated uniformly by `publication-gates.ts` against the type's static
 * publication policy.
 */
export interface Observation {
  /** Stable derived id (never clock-based). */
  id: string;
  /** The detector key that produced this observation (kebab-case). */
  detectorKey: string;
  /**
   * The ONE finding type this closed objective fact establishes. This is not a
   * semantic verdict: the predicate exists solely to close that one objective
   * fact (e.g. "the terminal answer is an internal instruction with no
   * user-facing answer" objectively establishes `incoherent-answer`). Detectors that
   * can only raise a semantic suspicion emit cues instead and never set this.
   */
  categoryKey: FindingType;
  stage: FindingStage;
  attribution: FindingAttribution;
  reviewFamily: ReviewFamily;
  /** Stable per-detector signature used for de-duplication and finding fingerprints. */
  signature: string;
  severity: FindingSeverity;
  /** Neutral, objective headline (carried verbatim to the finding for matching). */
  title: string;
  /** Objective description of the closed fact. */
  summary: string;
  /**
   * Objective basis for the observation (the closed fact restated), formerly the
   * objective part of `diagnosticRationale`. Never repair advice — that lives in
   * review. May be null when the summary is already self-explanatory.
   */
  basis: string | null;
  evidenceRefs: DiagnosticEvidenceRef[];
  anchor: EvidenceLocation | null;
  observedParticipant: string | null;
  /**
   * The structural assertion that was closed to establish a verifiable fact
   * (field equality / cardinality), retained for audit/grounding. Detector
   * shape/state observations omit it.
   */
  assertion: StructuralAssertion | null;
  /**
   * Objective recovery attribute: the structurally-detected problem was
   * demonstrably recovered later (same-tool success / verification / alternative
   * path). The publication gate suppresses recovered observations for types
   * whose policy says so; this field is evidence, not the decision.
   */
  recovered: boolean;
  /** Closed, objective detector metadata (no scoring/review fields). */
  metadata: Record<string, unknown>;
}

/**
 * An {@link Observation} that has been run through the objective publication
 * gates: `gateReason` is null when publishable on the rule-signals profile, otherwise the
 * reason it was closed-but-withheld.
 */
export interface DetectedObservation extends Observation {
  /** Objective gate result for the rule-signals profile: null when publishable. */
  gateReason: PublicationGateReason | null;
}

/**
 * The full deterministic detection result for one conversation: observations
 * partitioned by the objective publication gates, plus neutral evidence cues
 * (which are never gated into findings).
 */
export interface DetectionResult {
  /** Observations that pass the objective publication gates (rule-path confirmed). */
  published: DetectedObservation[];
  /** Observations closed but withheld by an objective gate (recorded, silent). */
  withheld: DetectedObservation[];
  /** Neutral evidence cues for the review bundle (never rule-path findings). */
  cues: EvidenceCue[];
}
