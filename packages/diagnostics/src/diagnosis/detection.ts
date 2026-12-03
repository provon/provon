import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { projectDiagnosticTrajectory } from '../trajectory/projection.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';
import type { DetectorEnvironment } from '../detectors/types.js';
import { buildLedger } from '../facts/ledger.js';
import type { Ledger } from '../facts/ledger.js';
import { runDetectors } from '../detectors/run-detectors.js';
import { diagnosticDetectors } from '../detectors/catalog.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { Observation, DetectedObservation } from '../detectors/observation.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { confirmed } from './signal-decision.js';
import { observationToSignal } from '../detectors/review-bridge.js';
import type { ConversationDiagnosisOptions, PreparedDiagnosticAnalysis } from './types.js';

export interface DetectSignalsDeps {
  env?: DetectorEnvironment;
}

/**
 * Detection stage (Wave-2 cutover): project the source evidence into a
 * DiagnosticTrajectory, build the thin fact ledger once, then run the whole
 * deterministic detection registry over it.
 *
 * This replaces the legacy per-detector catalog loop. The detector returns closed,
 * objective observations (already split into rule-path `published` vs
 * objectively-`withheld`), plus neutral evidence `cues` that never become
 * rule-path findings. There is no per-detector score/confidence, no lead
 * tier, and no detection-time causal wiring here.
 */
export function detectSignals(
  deps: DetectSignalsDeps,
  trajectory: ConversationTrajectoryEvidence,
  options?: ConversationDiagnosisOptions,
): PreparedDiagnosticAnalysis {
  const env = options?.env ?? deps.env ?? defaultDetectorEnvironment();
  const diagnosticTrajectory = projectDiagnosticTrajectory(trajectory, env);
  // Build the thin fact ledger ONCE here; every detector reads facts / outcome
  // contradictions rather than re-extracting them from the trajectory.
  const ledger: Ledger = buildLedger(diagnosticTrajectory, env);
  const selectedCategoryKeys =
    options?.categoryKeys && options.categoryKeys.length > 0 ? new Set(options.categoryKeys) : null;

  const detection = runDetectors(diagnosticDetectors, diagnosticTrajectory, ledger, env);

  // Scope observations to the requested category set. Cues are routed to their
  // review lens later, so they are filtered when materialized into review signals.
  const inScope = (observation: Observation): boolean =>
    !selectedCategoryKeys || selectedCategoryKeys.has(observation.categoryKey);

  return {
    trajectory: diagnosticTrajectory,
    ledger,
    detection: {
      published: detection.published.filter(inScope),
      withheld: detection.withheld.filter(inScope),
      cues: detection.cues,
    },
  };
}

/**
 * Rule-path materialization.
 *
 * On the pure rule-signals profile there is no model and no lead tier: every
 * observation that passed the objective publication gates is a deterministic
 * confirmed finding, and every neutral cue stays bundled (unsurfaced). We reuse
 * the existing finding projection by expressing published observations as
 * already-adjudicated `confirmed` assessments — this keeps evidence ordering,
 * fingerprints and the external Finding shape byte-stable while removing the
 * whole triage/admission/lead/corroboration machinery from the rule path.
 */
export function publishedAssessments(
  published: readonly DetectedObservation[],
  conversation: DiagnosticTrajectory,
): EvaluatedSignal[] {
  return published.map((observation) => ({
    signal: observationToSignal(observation, conversation),
    decision: confirmed('deterministic'),
    observationRole: 'independent',
    rootSignalId: null,
    pendingReview: false,
  }));
}
