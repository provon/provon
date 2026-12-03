import type { DiagnosticCatalog } from '../detectors/catalog.js';
import type { DetectorEnvironment } from '../detectors/types.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type {
  DiagnosisAssessment,
  DiscoveryAdmission,
  DiscoveryProposal,
  FindingDraft,
  ReviewBundle,
} from './schema.js';

/**
 * Post-publication gate for globally-discovered findings.
 *
 * This is the ONLY thing standing between a model proposal and a published
 * finding. It is deliberately limited to deterministic structural/protocol
 * integrity checks — it NEVER semantically classifies ("is this really an X?")
 * and NEVER applies a score/confidence threshold. The model's confidence is
 * recorded for audit only.
 *
 * Allowed checks:
 *  - schema shape (decision/category/statement present and well-formed)
 *  - evidence existence (fact ids exist in the bundle) and ownership (≥1 cited)
 *  - parent reference integrity
 *  - deduplication across entries
 */

export interface PostGateContext {
  bundle: ReviewBundle;
  catalog: DiagnosticCatalog;
  conversation: DiagnosticTrajectory;
  env: DetectorEnvironment;
  /** Rule signal ids already admitted (accepted/reclassified) this run. */
  admittedSignalIds: ReadonlySet<string>;
  /**
   * Rule findings already admitted this run, with their final category and the
   * fact ids their evidence cited. Used for deterministic cross-entry dedup: a
   * discovery that describes the SAME problem as an accepted rule finding (same
   * category + overlapping cited facts) publishes only once.
   */
  acceptedRuleFindings: readonly { categoryKey: string; factIds: readonly string[] }[];
  diagnosisAssessment?: DiagnosisAssessment;
}

const MAX_STATEMENT_CHARS = 320;

const DISCOVERY_INFERABLE_ROLES = new Set([
  'claim',
  'claimed_statement',
  'final_answer',
  'tool_result',
  'operation_call',
  'latest_entity_state',
  'goal',
  'policy_constraint',
]);

function discoveryEvidenceRoles(factIds: readonly string[], bundle: ReviewBundle): Set<string> {
  const roles = new Set<string>();
  const selected = new Set(factIds);
  for (const fact of bundle.facts) {
    if (!selected.has(fact.factId)) continue;
    roles.add(fact.evidenceRole);
    if (
      fact.kind === 'assistant_message' ||
      fact.kind === 'final_answer' ||
      fact.kind === 'inference' ||
      fact.kind === 'span'
    ) {
      roles.add('claim');
      roles.add('claimed_statement');
      if (fact.kind === 'final_answer') roles.add('final_answer');
    }
    if (fact.kind === 'tool_result') {
      roles.add('tool_result');
      roles.add('latest_entity_state');
    }
    if (fact.kind === 'tool_call') roles.add('operation_call');
    if (fact.kind === 'user_message') roles.add('goal');
    if (fact.kind === 'constraint' || fact.kind === 'system_message')
      roles.add('policy_constraint');
  }
  return roles;
}

/**
 * Admit the model's discovered proposals. Returns one admission per proposal,
 * aligned by index. Admitted proposals compile a {@link FindingDraft}; rejected
 * ones carry a structural reason and never publish.
 */
export function admitDiscoveries(
  proposals: readonly DiscoveryProposal[],
  ctx: PostGateContext,
): DiscoveryAdmission[] {
  const bundleFactIds = new Set(ctx.bundle.facts.map((fact) => fact.factId));
  // Map a parent reference (a rule signalId or an earlier discovery entryId) to
  // a known, admitted parent. Built incrementally as earlier proposals admit.
  const admittedEntryIds = new Set<string>();
  const admittedEvidenceByEntryId = new Map<string, ReadonlySet<string>>();
  // Anchor signature for cross-entry deduplication: category + sorted supporting
  // fact ids. Two entries with the same signature describe the same observation.
  const seenSignatures = new Map<string, string>();

  const result: DiscoveryAdmission[] = [];
  for (const proposal of proposals) {
    result.push(
      admitOne(proposal, ctx, {
        bundleFactIds,
        admittedEntryIds,
        admittedEvidenceByEntryId,
        seenSignatures,
      }),
    );
    const admission = result[result.length - 1]!;
    if (admission.admitted) {
      admittedEntryIds.add(proposal.entryId);
      admittedEvidenceByEntryId.set(proposal.entryId, new Set(proposal.supportingFactIds));
    }
  }
  return result;
}

function admitOne(
  proposal: DiscoveryProposal,
  ctx: PostGateContext,
  state: {
    bundleFactIds: ReadonlySet<string>;
    admittedEntryIds: Set<string>;
    admittedEvidenceByEntryId: Map<string, ReadonlySet<string>>;
    seenSignatures: Map<string, string>;
  },
): DiscoveryAdmission {
  // The model must itself accept the proposal; a reject/abstain declines it.
  if (proposal.decision !== 'accept') {
    return { admitted: false, reason: 'declined' };
  }
  if (!proposal.entryId) return { admitted: false, reason: 'schema_invalid' };

  // Case-level assessment enum: only an explicit `supported_issue_present`
  // proposal may publish. A legacy response defaults to
  // `insufficient_information`, so old shapes fail closed here.
  if (proposal.caseAssessment !== 'supported_issue_present') {
    return { admitted: false, reason: 'assessment_not_supported' };
  }
  const criterionReason = criterionAdmissionReason(proposal, ctx);
  if (criterionReason) return { admitted: false, reason: criterionReason };

  // Category must be both real and enabled for this conversation-scoped run.
  const discoverableCategories = new Set(
    ctx.bundle.discoverableCategories.map((item) => item.type),
  );
  const definition = ctx.catalog.get(proposal.categoryKey);
  if (!definition || !discoverableCategories.has(proposal.categoryKey)) {
    return { admitted: false, reason: 'unknown_category' };
  }

  // Evidence existence + non-empty ownership.
  if (proposal.supportingFactIds.length === 0) {
    return { admitted: false, reason: 'missing_evidence' };
  }
  for (const factId of proposal.supportingFactIds) {
    if (!state.bundleFactIds.has(factId)) return { admitted: false, reason: 'fact_out_of_scope' };
  }
  // Apply the target category's declarative minimum to discoveries as well as
  // rule verdicts. This is category-level policy, not source/case-specific logic.
  const requirements = definition.review.discoveryEvidenceRequirements;
  if (requirements) {
    if (proposal.supportingFactIds.length < requirements.minimumSupportingFacts) {
      return { admitted: false, reason: 'missing_evidence' };
    }
    const inferableRequiredRoles = requirements.requiresRoles.filter((role) =>
      DISCOVERY_INFERABLE_ROLES.has(role),
    );
    const observedRoles = discoveryEvidenceRoles(proposal.supportingFactIds, ctx.bundle);
    if (inferableRequiredRoles.some((role) => !observedRoles.has(role))) {
      return { admitted: false, reason: 'missing_required_evidence' };
    }
  }
  // Cited contradicting facts must also exist in the bundle (structural validity).
  for (const factId of proposal.contradictingFactIds) {
    if (!state.bundleFactIds.has(factId)) return { admitted: false, reason: 'fact_out_of_scope' };
  }

  // Explicit case-level evidence assessment. A discovery publishes
  // only when the model closed the assessment: no evidence still missing, the
  // strongest normal explanation ruled out, and the direct evidence sufficient.
  // A legacy response omits this block, so the parser leaves it OPEN and these
  // structural checks fail closed.
  if (proposal.evidence.missingFactIds.length > 0) {
    return { admitted: false, reason: 'incomplete_evidence' };
  }
  if (!proposal.evidence.normalExplanationRuledOut) {
    return { admitted: false, reason: 'normal_explanation_unruled' };
  }
  if (proposal.evidence.evidenceSufficiency !== 'sufficient') {
    return { admitted: false, reason: 'insufficient_evidence' };
  }

  // Statement non-empty and bounded.
  const statement = proposal.statement.trim();
  if (!statement || statement.length > MAX_STATEMENT_CHARS) {
    return { admitted: false, reason: 'invalid_statement' };
  }

  // Parent reference integrity (structural only).
  const usesParent = proposal.causalRole === 'consequence' || proposal.causalRole === 'duplicate';
  if (usesParent) {
    if (!proposal.parentRefId) return { admitted: false, reason: 'missing_parent' };
    const parentKnown =
      ctx.admittedSignalIds.has(proposal.parentRefId) ||
      state.admittedEntryIds.has(proposal.parentRefId);
    if (!parentKnown) return { admitted: false, reason: 'invalid_parent' };
    const parentEvidence = state.admittedEvidenceByEntryId.get(proposal.parentRefId);
    if (
      parentEvidence &&
      proposal.supportingFactIds.every((factId) => parentEvidence.has(factId))
    ) {
      return { admitted: false, reason: 'duplicate' };
    }
  }

  // Cross-entry dedup against accepted rule findings: same category AND an
  // overlapping cited fact means the model re-discovered a problem the rule
  // already published. Publish it once (the rule finding wins).
  for (const rule of ctx.acceptedRuleFindings) {
    if (rule.categoryKey !== proposal.categoryKey) continue;
    const overlap = proposal.supportingFactIds.some((factId) => rule.factIds.includes(factId));
    if (overlap) return { admitted: false, reason: 'duplicate' };
  }

  // Cross-entry deduplication: same category + same cited anchor set merges.
  const signature = discoverySignature(proposal);
  const priorEntryId = state.seenSignatures.get(signature);
  if (priorEntryId !== undefined) {
    return { admitted: false, reason: 'duplicate' };
  }
  state.seenSignatures.set(signature, proposal.entryId);

  const draft: FindingDraft = {
    categoryKey: proposal.categoryKey,
    evidenceFactIds: [...proposal.supportingFactIds],
    contradictingFactIds: [...proposal.contradictingFactIds],
    causalRole: proposal.causalRole,
    parentSignalId: proposal.parentRefId,
    statement,
    criterionIds: proposal.criterionIds,
    proofMode: proposal.proofMode,
  };
  return { admitted: true, reason: 'ok', draft };
}

function criterionAdmissionReason(
  proposal: DiscoveryProposal,
  ctx: PostGateContext,
): DiscoveryAdmission['reason'] | null {
  // Two additive discovery modes share one response array:
  // - Context v1 evidence-first discoveries omit criterionIds/proofMode and keep
  //   the original evidence gate.
  // - Criteria-assisted discoveries opt in with non-empty criterionIds; they
  //   must then satisfy the complete criterion/proof gate below.
  // This prevents TaskCriteria from suppressing Context v1 recall while still
  // allowing it to add strictly-audited findings.
  const criteria = ctx.bundle.taskCriteria;
  const assessment = ctx.diagnosisAssessment;
  const criterionIds = proposal.criterionIds ?? [];
  const criteriaOptIn = criterionIds.length > 0;
  if (!criteriaOptIn) return null;
  if (!criteria || !assessment) return 'missing_criterion';
  if (assessment.caseAssessment !== 'supported_issue_present') {
    return 'assessment_not_supported';
  }
  if (!proposal.proofMode) return 'missing_criterion';
  const known = new Set(
    [
      ...criteria.explicitConstraints,
      ...criteria.requiredOutcomes,
      ...criteria.requiredActions,
    ].map((criterion) => criterion.id),
  );
  const byId = new Map(
    assessment.criterionAssessments.map((item) => [item.criterionId, item] as const),
  );
  const bundleFactIds = new Set(ctx.bundle.facts.map((fact) => fact.factId));
  for (const criterionId of criterionIds) {
    if (!known.has(criterionId)) return 'missing_criterion';
    const item = byId.get(criterionId);
    if (!item || item.status !== 'violated' || !item.normalExplanationRuledOut) {
      return 'criterion_not_violated';
    }
    if (item.missingEvidenceRequirements.length > 0 || item.supportingFactIds.length === 0) {
      return 'criterion_not_violated';
    }
    if (
      item.supportingFactIds.some((factId) => !bundleFactIds.has(factId)) ||
      item.contradictingFactIds.some((factId) => !bundleFactIds.has(factId))
    ) {
      return 'criterion_not_violated';
    }
  }
  if (
    proposal.proofMode === 'omission' &&
    (criteria.completionMode === 'unknown' || !criteria.runEnded || !criteria.coverageComplete)
  ) {
    return 'omission_not_provable';
  }
  return null;
}

/** Deterministic signature used to merge duplicate discovered entries. */
function discoverySignature(proposal: DiscoveryProposal): string {
  return [proposal.categoryKey, [...proposal.supportingFactIds].sort().join(',')].join('|');
}
