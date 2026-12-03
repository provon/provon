import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import type { DiagnosticEvidenceRef } from '../trajectory/model.js';
import type { FindingAttribution, FindingStage, FindingType } from '../taxonomy/finding-types.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import type { FindingObservationRole, FindingSeverity } from '../findings/types.js';

/** A concrete problem indicator derived from trajectory facts. */
export interface DiagnosticSignal {
  id: string;
  categoryKey: FindingType;
  stage: FindingStage;
  attribution: FindingAttribution;
  reviewFamily: ReviewFamily;
  evidenceKind: EvidenceKind;
  observedParticipant: string | null;
  title: string;
  summary: string;
  severity: FindingSeverity;
  score: number;
  confidence: number;
  signalSignature: string;
  evidenceRefs: DiagnosticEvidenceRef[];
  causality: {
    kind: 'independent' | 'consequence';
    causedBy: string[];
  };
  anchor: EvidenceLocation | null;
  rootCauseLocation: EvidenceLocation | null;
  diagnosticRationale: string | null;
  remediationHint: string | null;
  relatedEventIds: string[];
  metadata: SignalMetadata;
  /**
   * The evidence-chain / aggregation / tool-lifecycle baggage this signal carries
   * into its disposition. Built by {@link buildSignal} from the signal's own
   * evidence (never left empty for an admissible lead/rejection), and copied onto
   * the lead/rejected `SignalDecision.handoff` so a disposition is self-contained.
   */
  handoff: SignalHandoff;
}

export const EVIDENCE_KINDS = [
  'mechanical_predicate',
  'verifiable_predicate',
  'lexical_lead',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

// --- Single authoritative diagnosis status ---------------------------------

/**
 * The ONE authoritative publication state of an evaluated signal. This replaces
 * the previously overlapping `decision.kind`, `presentationTier` and scattered
 * confirmation/audit statuses: a signal has exactly one of these, and every
 * downstream consumer (finding projection, telemetry funnel, ranking) reads it
 * directly. There is no secondary state to reconcile.
 *
 *   - `confirmed`  — mechanically proven or model-adjudicated into a Finding.
 *   - `lead`       — a credible but unclosed signal kept visible in a separate,
 *                    non-scored tier; it needs a human or a later review.
 *   - `rejected`   — the reviewer looked at it and ruled it out (dismissed /
 *                    duplicate), or the deterministic sweep explicitly rejected
 *                    it. Recorded, not silently dropped.
 *   - `withheld`   — suppressed by a mechanical gate, an unclosed proof, or a
 *                    review/infra failure; never surfaced.
 */
export const DIAGNOSIS_STATUSES = ['confirmed', 'lead', 'rejected', 'withheld'] as const;
export type DiagnosisStatus = (typeof DIAGNOSIS_STATUSES)[number];

/** Why a credible signal could not be raised to a strict conclusion. */
export type SignalLeadReason =
  /**
   * A corroborated lexical lead surfaced because structured review — which was
   * expected to run — was unavailable (fail-closed reviewed path only). Under
   * the pure rule-signals profile review never runs, so this reason never
   * appears there; leads are instead surfaced as {@link 'unclosed_lexical_signal'}.
   */
  | 'review_unavailable'
  | 'review_inconclusive'
  | 'review_budget_exhausted'
  /** A corroborated lexical lead the rules could not close and which is surfaced
   *  as a non-scored lead on the rule-signals profile. No review was expected,
   *  so the lead is unclosed-by-rules, not review-unavailable. */
  | 'unclosed_lexical_signal';

/**
 * Stable prefix used by every model-review-derived reason
 * (`model_review_dismissed` / `model_review_duplicate` / `model_review_unavailable`
 * / `model_review_error` / `model_review_inconclusive`). Centralized here so the
 * reason bucketers in the diagnosis pipeline never re-declare the literal.
 */
export const MODEL_REVIEW_REASON_PREFIX = 'model_review_';

/** Why a signal was explicitly ruled out by review or the deterministic sweep. */
export type SignalRejectionReason =
  | 'model_review_dismissed'
  | 'model_review_duplicate'
  | 'deterministic_rejected';

export type SignalWithholdReason =
  | 'recovered'
  | 'score_below_min'
  | 'confidence_below_min'
  | 'no_precise_evidence'
  | 'no_terminal_impact'
  | 'causal_parent_not_published'
  | 'publication_cap'
  | 'proof_not_closed'
  | 'rule_confidence_below_min'
  /**
   * A one-event lexical lead the rules could not close and which carries no
   * independent corroborating event. It is withheld rather than surfaced as a
   * lead: the mechanical gate found the evidence insufficient to publish even a
   * non-scored lead. Distinct from {@link 'model_review_unavailable'}, which is a
   * fail-closed withhold of a candidate the review boundary never reached.
   */
  | 'insufficient_corroboration'
  | 'model_review_unavailable'
  | 'model_review_error'
  | 'model_review_inconclusive';

/**
 * Tool lifecycle handoff carried on a lead/rejection: what role the tool played,
 * what its outcome was, whether it had a side effect, and what action the agent
 * committed to after it. This is the bridge a human reviewer (or a later run)
 * uses to resume the investigation without re-reading the whole trajectory.
 */
export interface ToolLifecycleHandoff {
  role: string | null;
  outcome: string | null;
  sideEffect: string | null;
  committedAction: string | null;
}

/**
 * Evidence-chain / anchor / aggregation baggage attached to a lead or rejection.
 * The stable {@link aggregationKey} groups equivalent leads/rejections across
 * conversations; {@link evidenceChain} is the ordered refs that justified the
 * disposition and {@link anchor} the decisive location.
 */
export interface SignalHandoff {
  aggregationKey: string;
  evidenceChain: readonly DiagnosticEvidenceRef[];
  anchor: EvidenceLocation | null;
  tool: ToolLifecycleHandoff | null;
}

/**
 * The single authoritative decision for one signal. The `status` field is the
 * only publication state; the structured reason + handoff travel with the
 * disposition so a lead/rejection is self-contained.
 */
export type SignalDecision =
  | { status: 'confirmed'; source: 'deterministic' | 'review' }
  | { status: 'lead'; reason: SignalLeadReason; handoff?: SignalHandoff }
  | { status: 'rejected'; reason: SignalRejectionReason; handoff?: SignalHandoff }
  | { status: 'withheld'; reason: SignalWithholdReason };

export interface EvaluatedSignal {
  signal: DiagnosticSignal;
  decision: SignalDecision;
  observationRole: FindingObservationRole;
  rootSignalId: string | null;
  /**
   * Internal work-queue flag, NOT a publication state: this admissible signal
   * still has to be adjudicated by the structured model review. It is set by the
   * admission layer and cleared (by resolving into confirmed/lead/rejected/
   * withheld) by the review execution. A finished diagnosis never leaves it set.
   */
  pendingReview: boolean;
}

export interface SignalMetadata {
  causesLifecycleKeys?: readonly string[];
  planStepLifecycleKey?: string;
  recovered?: boolean;
  review?: unknown;
  [key: string]: unknown;
}
