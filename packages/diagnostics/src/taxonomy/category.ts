/** Mechanical gates that every signal must pass before publication. */
export interface CategoryPublicationPolicy {
  minScore: number;
  minConfidence: number;
  requirePreciseEvidence: boolean;
  requireTerminalImpact: boolean;
  suppressIfRecovered: boolean;
}

/**
 * Structural fact pattern used to build a bounded evidence closure. This is a
 * signal-level evidence-collection strategy, NOT a finding classification: one
 * finding type can be closed under different families depending on which facts
 * establish it.
 */
export type ReviewFamily =
  | 'numeric_values'
  | 'handoff_outcome'
  | 'operation_state'
  | 'provider_interruption'
  | 'claim_evidence_gap'
  | 'goal_outcome';

/**
 * Generic, declarative evidence requirements for one finding. It names the
 * evidence semantics the admission/post gates read uniformly:
 *
 *   - `requiresRoles`      : evidence roles a candidate MUST cite to be confirmed.
 *   - `minimumSupportingFacts` : minimum cited supporting facts before publishing.
 *   - `confusableWith`     : generic benign explanations this finding is commonly
 *     mistaken for; the reviewer must rule them out.
 *   - `rejectIf`           : deterministic structural predicates that force rejection.
 */

/** A generic, deterministic reject predicate, evaluated over the cited facts. */
export type EvidenceRejectCondition =
  | { kind: 'overlapping_support_and_counter' }
  | { kind: 'support_fact_is_counter_evidence' };

export interface EvidenceRequirements {
  requiresRoles: readonly string[];
  minimumSupportingFacts: number;
  confusableWith: readonly string[];
  rejectIf: readonly EvidenceRejectCondition[];
}
