import type { ReviewFamily } from '../taxonomy/category.js';
import type { ReviewerDiscoveryPolicy } from './coverage.js';
import type { FindingReviewPolicy, FindingType } from '../taxonomy/finding-types.js';
import type { ReviewInput } from './review-request.js';
import type { ReviewOutput } from './review-response.js';

/** A telemetry evidence reference. */
export interface EvidenceRef {
  eventId: string;
  spanId?: string;
  stepIndex?: number;
}

export type EvidencePolarity = 'supporting' | 'contradicting' | 'neutral';

export interface EvidenceFact {
  factId: string;
  kind: string;
  /** The polarity this fact plays in its owning signal closure. */
  polarity: EvidencePolarity;
  /**
   * The semantic evidence role from the category review policy that claimed
   * this fact (e.g. `tool_result`, `subagent_final_response`). Distinct from
   * {@link polarity}, which carries the supporting/contradicting/neutral stance.
   */
  evidenceRole: string;
  title: string | null;
  content: string | null;
  sequence: number | null;
  /** Stable trajectory event identity; factId is an opaque review reference. */
  sourceEventId: string;
  evidenceRefs: readonly EvidenceRef[];
}

export interface StructuralRelation {
  type: 'shares_fact' | 'precedes';
  signalIds: readonly [string, string];
  factId?: string;
}

/** A fact's semantic role within one signal's evidence closure. */
export interface SignalEvidenceLink {
  signalId: string;
  factId: string;
  evidenceRole: string;
  polarity: EvidencePolarity;
}

export interface TrajectoryMessageContext {
  type: 'message';
  /** Present only when this message is an admissible evidence fact. */
  factId?: string;
  sourceEventId: string | null;
  sequence: number | null;
  kind: string;
  title: string | null;
  status: string | null;
  toolName: string | null;
  evidenceDistance: number;
  content: string | null;
  originalChars: number;
  omittedChars: number;
  truncated: boolean;
}

export interface TrajectorySegmentContext {
  type: 'segment';
  startSequence: number | null;
  endSequence: number | null;
  messageCount: number;
  kinds: Record<string, number>;
  tools: string[];
  errorCount: number;
  negativeResultCount: number;
  summary: string;
}

export type TrajectoryContextItem = TrajectoryMessageContext | TrajectorySegmentContext;

export type CriterionSource = 'user' | 'protocol';

export interface Criterion {
  id: string;
  statement: string;
  sourceFactIds: readonly string[];
  source: CriterionSource;
}

export interface UserIntentTurn {
  sequence: number;
  statement: string;
  sourceFactId: string;
}

export interface TaskCriteria {
  goal: string | null;
  /** Ordered user turns used to resolve revisions, substitutions, and confirmations. */
  userIntentHistory?: readonly UserIntentTurn[];
  explicitConstraints: readonly Criterion[];
  requiredOutcomes: readonly Criterion[];
  requiredActions: readonly Criterion[];
  completionMode: 'final-message' | 'structured-terminal' | 'either' | 'unknown';
  runEnded: boolean;
  coverageComplete: boolean;
}

export type CriterionAssessmentStatus = 'satisfied' | 'violated' | 'unknown';

export interface CriterionAssessment {
  criterionId: string;
  status: CriterionAssessmentStatus;
  supportingFactIds: readonly string[];
  contradictingFactIds: readonly string[];
  missingEvidenceRequirements: readonly string[];
  strongestNormalExplanation: string | null;
  normalExplanationRuledOut: boolean;
}

export type ProofMode = 'contradiction' | 'omission';

export interface DiagnosisAssessment {
  taskCriteria: TaskCriteria;
  caseAssessment: CaseAssessment;
  criterionAssessments: readonly CriterionAssessment[];
}

export interface CompressedTrajectoryContext {
  originalMessageCount: number;
  detailedMessageCount: number;
  segmentCount: number;
  contentChars: number;
  truncatedMessageCount: number;
  items: TrajectoryContextItem[];
}

/**
 * One signal under review, serialized for the model. This is a VIEW of the
 * domain {@link DiagnosticSignal} — same id and categoryKey — not a parallel
 * model: the projection strips detector-provenance fields (title/summary/
 * score/severity) and carries only the neutral facts plus the category's
 * review policy. The model votes a disposition (confirmed/dismissed/reclassified/
 * inconclusive) against the policy attached here. It may author a classification
 * only inside the closed production taxonomy: a `confirmed` verdict keeps the
 * detector's built-in category untouched, while a `reclassified` verdict must name
 * an explicit built-in member of this category's `allowedReclassifyTo`. In the
 * same call it may also propose globally-discovered findings (when the bundle's
 * discovery policy is whole_trajectory, see {@link ReviewBundle.discoveryPolicy}) under a
 * discoverable built-in. It can
 * never invent a free-form label: the taxonomy is the immutable built-in catalog,
 * independent of any external evaluation labels or gold.
 *
 * Neutral proposition fields (claimText, operationName, interruption flags…)
 * ride on `metadata`, the same detector-populated bag the rule layer uses;
 * the review boundary whitelists which keys it serializes.
 *
 * The one non-neutral field is {@link ReviewSignalView.mechanicalStatement}: it
 * is the detector's factual headline, never serialized, and exists only so a
 * reviewer that cannot author text (a decision model) can compile the published
 * statement mechanically.
 */
export interface ReviewSignalView {
  /** Equals the DiagnosticSignal id; verdicts key back on it. */
  signalId: string;
  /**
   * The detector's declared category. Serialized under a neutral name for the
   * model; the policy attached below constrains what it may do with it.
   */
  categoryKey: FindingType;
  /**
   * The detector's factual headline for this signal. It is NEVER serialized to
   * the model (see `review-request.ts`); it exists so a reviewer that cannot
   * author text — a decision model answering typed questions — can still
   * compile the published finding statement from mechanically established
   * facts instead of inventing one.
   */
  mechanicalStatement: string;
  /** Evidence-closure strategy for this signal (drives neutral-fact collection). */
  reviewFamily: ReviewFamily;
  /** Structural evidence-closure policy and model-facing classification constraints. */
  reviewPolicy: FindingReviewPolicy & {
    family: ReviewFamily;
    categoryOptions: readonly {
      type: FindingType;
      label: string;
      description: string;
    }[];
  };
  /** Direct evidence seed refs (eventId/spanId/step) for closure resolution. */
  directFactRefs: readonly string[];
  /** Whitelisted neutral proposition fields, sourced from signal metadata. */
  facts: Record<string, unknown>;
  /**
   * Stage-2 deterministic verification conclusion, shown to the model as context
   * (facts/counter-evidence) — never as a publication gate:
   *   - `verified`     — mechanical gates passed;
   *   - `inconclusive` — semantic judgment required;
   *   - `rejected`     — the deterministic sweep rejected the candidate
   *     (recovered / below thresholds / no precise evidence). The model still
   *     sees it with the counter-evidence and may independently accept it.
   * This is the mechanical opinion, not a publication decision.
   */
  deterministicVerdict: 'verified' | 'inconclusive' | 'rejected';
  /** Neutral reason for {@link deterministicVerdict}. */
  deterministicReason: string | null;
}

/**
 * The full payload handed to the model in one call per conversation.
 *
 * The same single call both (A) adjudicates the rule-hinted {@link signals} and
 * (B) performs conversation-level global discovery over {@link trajectoryContext}:
 * the model may propose findings no rule surfaced. The deterministic post gate
 * validates every proposal; the model never directly publishes.
 */
export interface ReviewBundle {
  conversationId: string;
  /** Explicit task evaluation basis derived only from user and protocol facts. */
  taskCriteria?: TaskCriteria;
  /** Internal evidence records used by the mechanical admission gate. */
  facts: readonly EvidenceFact[];
  /** Multi-resolution trajectory sent to the model instead of a duplicate fact list. */
  trajectoryContext: CompressedTrajectoryContext;
  /** Rule-hinted signals under review (may be empty when no rule fired). */
  signals: readonly ReviewSignalView[];
  signalEvidenceLinks: readonly SignalEvidenceLink[];
  structuralRelations: readonly StructuralRelation[];
  policyVersion: string;
  /**
   * Internal reviewer discovery policy for this call. `whole_trajectory` asks
   * the model for global discovery and it may return
   * {@link SignalReviewOutput.discoveries}; `candidates_only` only adjudicates
   * {@link signals}. The facts and trajectory context always contain enough
   * boundary evidence to cite even when {@link signals} is empty.
   */
  discoveryPolicy: ReviewerDiscoveryPolicy;
  /** Closed taxonomy the model may propose when discovering globally. */
  discoverableCategories: readonly {
    type: FindingType;
    label: string;
    description: string;
  }[];
}

export type CausalRole = 'root_cause' | 'independent' | 'consequence' | 'duplicate';

/**
 * Whether the direct evidence for a proposal is sufficient to establish the
 * issue. Anything but {@link EvidenceSufficiency}'s `sufficient` fails closed.
 */
export type EvidenceSufficiency = 'sufficient' | 'insufficient';

/**
 * The model's explicit, case-level assessment of whether THIS proposal describes
 * a real publishable problem. It is the single publication-bearing enum: the
 * post gate admits a proposal ONLY when it is {@link CaseAssessment}'s
 * `supported_issue_present`.
 *
 *   - `no_supported_issue_present` — the cited facts show no real problem (a
 *     benign/normal case: a complete-but-short narration, an intentional
 *     omission, an approved strategy difference, a business/user rejection, or a
 *     runtime that never required a final answer).
 *   - `supported_issue_present` — a real problem is directly supported by the
 *     cited evidence.
 *   - `insufficient_information` — the trajectory cannot decide either way.
 *
 * A legacy v2 response omits this field; the parser defaults it to
 * `insufficient_information`, so old responses fail closed at the post gate.
 */
export type CaseAssessment =
  | 'no_supported_issue_present'
  | 'supported_issue_present'
  | 'insufficient_information';

/**
 * The model's explicit, case-level evidence adjudication for ONE proposal.
 *
 * This is the necessary context assessment the model must close before a finding
 * may publish. The mechanical post gate reads these fields structurally and
 * fails closed on any open one; it never re-interprets prose. A proposal is
 * publishable ONLY when every field reads as "closed":
 *
 *   - {@link missingFactIds} is empty — no required/expected evidence is still
 *     absent from the trajectory;
 *   - {@link normalExplanation} was identified and {@link normalExplanationRuledOut}
 *     is true — the strongest benign explanation (a short-but-complete narration,
 *     an intentional omission, an approved strategy difference, an explicit
 *     business/user rejection, or a runtime that never required a final answer)
 *     was checked against the facts and ruled out, not merely assumed away;
 *   - {@link evidenceSufficiency} is `sufficient`.
 *
 * Old (v2) responses omit this block entirely. The parser then defaults to an
 * OPEN assessment (normal explanation NOT ruled out, insufficient evidence), so
 * legacy responses fail closed at the post gate rather than publishing.
 */
export interface ProposalEvidenceAssessment {
  /**
   * Required/expected evidence the model looked for but that is ABSENT from the
   * trajectory. These ids are by definition missing and need not exist in the
   * bundle; a non-empty list means the evidence base is incomplete and the
   * proposal must abstain rather than publish.
   */
  missingFactIds: readonly string[];
  /**
   * The strongest benign, normal explanation that also fits the cited facts.
   * `null` only when no normal explanation plausibly accounts for the facts.
   */
  normalExplanation: string | null;
  /**
   * Whether {@link normalExplanation} was actually inspected against the
   * trajectory and RULED OUT. A finding publishes only when this is `true`.
   */
  normalExplanationRuledOut: boolean;
  /** Whether the direct cited evidence is sufficient to establish the issue. */
  evidenceSufficiency: EvidenceSufficiency;
}

/**
 * The mechanical edits to apply to an admitted signal. The model authors the
 * factual {@link statement}, which the projection uses as the finding title and
 * summary (grounded in the cited facts, bounded in length by the admission gate).
 * What stays system-controlled is the taxonomy category: a `confirmed` verdict
 * keeps the detector's built-in category, and a `reclassified` verdict may only
 * swap to an allowed built-in — the model never invents a category of its own.
 */
export interface FindingDraft {
  /**
   * Taxonomy category for the published finding. Set ONLY for a
   * `reclassified` verdict, where it is the model-chosen member of that
   * category's `allowedReclassifyTo`. Omitted for `confirmed` verdicts.
   */
  categoryKey?: FindingType;
  evidenceFactIds: readonly string[];
  contradictingFactIds: readonly string[];
  causalRole: CausalRole;
  parentSignalId: string | null;
  /** The model's factual statement (becomes title/summary when confirmed). */
  statement: string;
  criterionIds?: readonly string[];
  proofMode?: ProofMode;
  /**
   * Event ids the publication layer must mechanically fold into the finding's
   * evidence even when the model could not cite them (e.g. an earlier
   * web-challenge node dropped by evidence-centered compression).
   */
  forcedEvidenceEventIds?: readonly string[];
  /** Fallback anchors for {@link forcedEvidenceEventIds} (node sequences). */
  forcedEvidenceSequences?: readonly number[];
}

export type SignalVerdictDecision = 'confirmed' | 'dismissed' | 'reclassified' | 'inconclusive';

/**
 * The closed set of review dispositions, as a runtime Set. Single source of
 * truth: both the protocol parser (validating raw model JSON) and the admission
 * gate (validating a parsed verdict) share it instead of re-listing the literal.
 */
export const REVIEW_DISPOSITIONS = new Set<string>([
  'confirmed',
  'dismissed',
  'reclassified',
  'inconclusive',
]);

/**
 * One review verdict per signal. Wire/output schema: the model votes on the
 * disposition and cites facts; the mechanical gate validates and the system
 * projects the outcome back onto the detector's signal.
 */
export interface ProposalEvidenceDecision {
  supportingFactIds: readonly string[];
  contradictingFactIds: readonly string[];
  caseAssessment: CaseAssessment;
  evidence: ProposalEvidenceAssessment;
}

export interface SignalVerdict extends ProposalEvidenceDecision {
  signalId: string;
  disposition: SignalVerdictDecision;
  /**
   * Omitted for `confirmed` (the detector category is preserved); required and
   * constrained for `reclassified`: must be in the category's
   * `allowedReclassifyTo`.
   */
  categoryKey?: string;
  causalRole: CausalRole;
  /** Parent signalId for consequence/duplicate; null otherwise. */
  parentSignalId: string | null;
  /** A concise factual statement grounded only in supportingFactIds. */
  findingStatement: string;
  /** Criteria whose violation this finding represents. */
  criterionIds?: readonly string[];
  /** Whether the proof is a direct contradiction or a missing required outcome/action. */
  proofMode?: ProofMode;
  rationale?: string;
  /**
   * Model's own confidence in the decision, 0..1. Optional — the mechanical
   * admission gate never uses it to bypass a fail-closed check; it is recorded
   * for audit and ranking.
   */
  confidence?: number;
}

export type ReviewRejectionReason =
  | 'ok'
  | 'unknown_signal'
  | 'fact_out_of_scope'
  | 'missing_evidence'
  | 'missing_required_evidence'
  | 'invalid_statement'
  | 'missing_proposal'
  | 'invalid_category'
  | 'category_not_allowed'
  | 'terminal_interruption_after_failure'
  | 'runtime_traceback_on_late_new_search'
  | 'terminal_traceback_with_earlier_challenge'
  | 'missing_parent'
  | 'invalid_parent'
  | 'cycle'
  | 'duplicate_assessment'
  | 'schema_invalid'
  | 'inconclusive'
  | 'dismissed'
  | 'incomplete_evidence'
  | 'normal_explanation_unruled'
  | 'insufficient_evidence'
  | 'assessment_not_supported'
  | 'missing_criterion'
  | 'criterion_not_violated'
  | 'omission_not_provable'
  | 'reject_condition_hit';

export interface ProposalAdmission<Reason extends string> {
  admitted: boolean;
  reason: Reason;
  draft?: FindingDraft;
}

export type ReviewAdmission = ProposalAdmission<ReviewRejectionReason>;

/**
 * One globally-discovered finding proposal from the model. The model found an
 * issue no rule hinted at. The model's `entryId` is ONLY a local reference for
 * parent linking — the system re-derives the signal id; the model's id
 * is never trusted as identity. Evidence is restricted to fact ids that exist in
 * {@link ReviewBundle.facts}.
 */
export interface DiscoveryProposal extends ProposalEvidenceDecision {
  /** Model-local reference id (for parent linking only; not persisted identity). */
  entryId: string;
  /** The model's own disposition on this proposal. */
  decision: 'accept' | 'reject' | 'abstain';
  /** Proposed taxonomy category (must be a builtin discoverable category). */
  categoryKey: FindingType;
  causalRole: CausalRole;
  /** Parent rule signalId OR another discovery's entryId; null otherwise. */
  parentRefId: string | null;
  /** Factual finding statement. */
  statement: string;
  /** Criteria whose violation this proposal represents. */
  criterionIds: readonly string[];
  /** Whether the proof is a direct contradiction or an omitted requirement. */
  proofMode?: ProofMode;
  /** Root-cause explanation. */
  rootCause: string | null;
  /** One-sentence reason for the decision. */
  reason: string | null;
  /** Model confidence 0..1; recorded for audit only, never a publish gate. */
  confidence: number | null;
  /** Attribution: this proposal originated from global discovery. */
  stage: 'global_discovery';
}

/**
 * Why the deterministic post gate rejected a discovered proposal. These are
 * purely structural/protocol integrity checks — never a semantic classification.
 */
export type DiscoveryRejectionReason =
  | 'ok'
  | 'schema_invalid'
  | 'unknown_category'
  | 'missing_evidence'
  | 'missing_required_evidence'
  | 'fact_out_of_scope'
  | 'invalid_statement'
  | 'missing_parent'
  | 'invalid_parent'
  | 'protocol_conflict'
  | 'duplicate'
  | 'incomplete_evidence'
  | 'normal_explanation_unruled'
  | 'insufficient_evidence'
  | 'assessment_not_supported'
  | 'missing_criterion'
  | 'criterion_not_violated'
  | 'omission_not_provable'
  | 'declined';

export type DiscoveryAdmission = ProposalAdmission<DiscoveryRejectionReason>;

/**
 * The model reviewer port. Implementations receive a fully-built
 * {@link ReviewBundle} and return one {@link SignalVerdict} per
 * signal (an assessment may consume several signals). They must not create
 * or reconstruct signals or evidence; the mechanical layer validates every
 * proposal and fails closed.
 */
export interface SignalReviewer<Context = void> {
  evaluate(input: ReviewInput, context: Context): Promise<ReviewOutput>;
}
