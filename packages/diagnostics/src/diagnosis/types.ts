import type { EvidenceWindow } from '@provon/observability/evidence/reference';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { CausalInferenceOptions } from './causal/signal-graph.js';
import type { DetectorEnvironment } from '../detectors/types.js';
import type { DiagnosisProfile } from './diagnosis-profile.js';
import type { ReviewerDiscoveryPolicy } from '../review/coverage.js';
import type { ReviewBundle } from '../review/schema.js';
import type { SignalReviewer } from '../review/schema.js';
import type { DiagnosticCatalog } from '../detectors/catalog.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { ReviewAuditCounters } from './review-audit.js';
import type { ReviewCache } from './review-cache.js';
import type {
  ConversationDiagnosisOutcome,
  FindingCandidate,
  FindingObservationRelationCandidate,
  FindingSeverity,
} from '../findings/types.js';
import type { EvaluatedSignal } from '../signals/types.js';
import type { Ledger } from '../facts/ledger.js';

export interface CategoryDiagnosisPolicy {
  minScore?: number;
  minDiagnosticConfidence?: number;
  severity?: FindingSeverity;
}

export interface ConversationDiagnosisOptions {
  minScore?: number;
  minDiagnosticConfidence?: number;
  reviewModel?: string | null;
  /**
   * The diagnosis profile this run produces. `rule-signals` runs the deterministic
   * sweep with no structured review; `reviewed-diagnosis` runs the full reviewed
   * pipeline (semantic review, causal adjudication, root-cause selection).
   * Defaults to `reviewed-diagnosis`.
   */
  profile?: DiagnosisProfile;
  /**
   * Internal reviewer discovery policy (only consulted under reviewed-diagnosis).
   * `candidates_only` adjudicates just rule-emitted candidates; `whole_trajectory`
   * also discovers problems no rule surfaced. Defaults to `candidates_only`.
   */
  reviewerDiscoveryPolicy?: ReviewerDiscoveryPolicy;
  /** Hard wall-clock for the single review model call; <=0 disables. */
  reviewTimeoutMs?: number;
  /**
   * Stable identity of the detector environment/settings/lexicon used to build
   * the signals. Changing this invalidates the review cache (a different detector
   * env must not reuse a review computed under another one).
   */
  envIdentity?: string;
  categoryKeys?: readonly string[];
  /** Effective per-category policy assembled from matching Rule profiles. */
  categoryPolicies?: Readonly<Record<string, CategoryDiagnosisPolicy>>;
  severityOverrides?: Partial<Record<string, FindingSeverity>>;
  /** Per-call detector environment override; wins over the deps default env. */
  env?: DetectorEnvironment;
  causalInference?: CausalInferenceOptions;
  maxPromotedFindings?: number;
}

export interface ConversationDiagnosisInput {
  trajectory: ConversationTrajectoryEvidence;
  window: EvidenceWindow;
  options?: ConversationDiagnosisOptions;
}

export interface PreparedDiagnosticAnalysis {
  trajectory: DiagnosticTrajectory;
  /** The thin fact ledger built once at detection time. */
  ledger: Ledger;
  /** The deterministic detection result over the detector registry. */
  detection: import('../detectors/observation.js').DetectionResult;
}

export interface ConversationDiagnosisResult {
  diagnosisInputHash: string;
  outcome: ConversationDiagnosisOutcome;
  confidence: number;
  rootCauseFindingId: string | null;
  reviewerRefs: string[];
  usedCachedReview: boolean;
  usedModelReview: boolean;
  reviewError: string | null;
  reviewAbstentions: number;
  reviewRequests: ReviewBundle[];
  /** Fail-closed audit counters; retained even when findings is empty. */
  reviewAudit: ReviewAuditCounters;
  /** ReviewOutput.metadata carried out for audit (model/provider/reason). */
  reviewMetadata: Record<string, unknown>;
  /**
   * The diagnosis profile this run actually executed under. Surfaced verbatim so
   * downstream funnel/telemetry projection never has to guess it: a
   * rule-signals run must not be reported as reviewed-diagnosis.
   */
  profile: DiagnosisProfile;
  /**
   * Real count of globally-discovered findings the model proposed that survived
   * the deterministic post gate and joined the merged candidate pool (entry 2
   * of the dual-entry funnel). Deduped against rule-admitted candidates.
   */
  discoveredCandidateCount: number;
  /** Raw number of discovery proposals the model returned (funnel Entry-2 inflow). */
  modelDiscoveredCandidateCount: number;
  signalAssessments: EvaluatedSignal[];
  findings: FindingCandidate[];
  causalRelations: FindingObservationRelationCandidate[];
  trajectory: DiagnosticTrajectory;
  /** Number of in-scope neutral review cues available to a reviewed run. */
  reviewCueCount: number;
}

/**
 * Collaborators a diagnosis runs against. The diagnosis functions hold no state
 * of their own: the catalog and reviewer are injected, and an optional
 * {@link ReviewCache} lets a composition root reuse model reviews across calls.
 */
export interface ConversationDiagnosisDeps<Context = void> {
  catalog: DiagnosticCatalog;
  reviewer?: SignalReviewer<Context> | null;
  /** Default detector environment; a per-call `options.env` overrides it. */
  env?: DetectorEnvironment;
  /** Optional review cache; omit (or pass null) for no caching. */
  reviewCache?: ReviewCache | null;
}

/** The diagnosis action as a function contract consumed by services/producers. */
export type ConversationDiagnose<Context = void> = (
  input: ConversationDiagnosisInput,
  ...context: Context extends void ? [] : [context: Context]
) => Promise<ConversationDiagnosisResult>;
