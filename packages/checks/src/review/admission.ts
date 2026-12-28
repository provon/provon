import type {
  ReviewBundle,
  ReviewRejectionReason,
  ReviewAdmission,
  SignalVerdict,
  FindingDraft,
} from './schema.js';
import type { ReviewSignalView } from './schema.js';
import { REVIEW_DISPOSITIONS } from './schema.js';
import { EVIDENCE_REQUIREMENTS } from './evidence-requirements.js';
import { isFindingType } from '../taxonomy/finding-types.js';

/**
 * Mechanical admission gate for corrective review. The model emits a flat
 * verdict per signal; this gate is the independent structural check that
 * decides whether it may publish, and then compiles the {@link FindingDraft}.
 * It holds no judgment: every rejection reason is a structural invariant.
 */

const PARENT_ROLES = new Set<string>(['consequence', 'duplicate']);

export function admitReviewVerdicts(
  verdicts: readonly SignalVerdict[],
  bundle: ReviewBundle,
  /** signalId -> the factIds contained in that signal's own evidence closure. */
  signalFactIds: ReadonlyMap<string, readonly string[]>,
): ReviewAdmission[] {
  const bundleSignalIds = new Set(bundle.signals.map((signal) => signal.signalId));
  const signalById = new Map(bundle.signals.map((signal) => [signal.signalId, signal] as const));

  // Duplicate signalId invalidates every copy.
  const idCounts = new Map<string, number>();
  for (const verdict of verdicts) {
    idCounts.set(verdict.signalId, (idCounts.get(verdict.signalId) ?? 0) + 1);
  }

  const reasons: ReviewRejectionReason[] = verdicts.map((verdict) => {
    if (!verdict.signalId || !bundleSignalIds.has(verdict.signalId)) return 'unknown_signal';
    if ((idCounts.get(verdict.signalId) ?? 0) > 1) return 'duplicate_assessment';
    if (!REVIEW_DISPOSITIONS.has(verdict.disposition)) return 'schema_invalid';

    if (verdict.disposition === 'dismissed') return 'dismissed';
    if (verdict.disposition === 'inconclusive') return 'inconclusive';

    // Rule-hinted verdicts preserve the Context v1 admission path. TaskCriteria
    // and CriterionAssessment are an additive discovery capability only: they
    // must never veto, narrow, or expand the evidence closure of an existing
    // rule candidate.
    if (verdict.caseAssessment !== 'supported_issue_present') {
      return 'assessment_not_supported';
    }

    const closure = new Set(signalFactIds.get(verdict.signalId) ?? []);
    if (verdict.supportingFactIds.length === 0) return 'missing_evidence';
    for (const factId of verdict.supportingFactIds) {
      if (!closure.has(factId)) return 'fact_out_of_scope';
    }
    if (!verdict.findingStatement.trim() || verdict.findingStatement.length > 320) {
      return 'invalid_statement';
    }

    const signal = signalById.get(verdict.signalId)!;
    const isIndependentRoot =
      verdict.causalRole === 'root_cause' || verdict.causalRole === 'independent';
    // B9 RETAINED as an explicit mechanical safety gate. The three
    // provider-interruption root-cause conditions are classified by
    // {@link providerInterruptionSafetyGate} (a named, unit-tested predicate,
    // ready to be surfaced to the model prompt as a candidate). We deliberately
    // KEEP the hard veto here rather than demoting them to model-only review:
    //
    //   First-principles reason: each gate describes an interruption that is
    //   downstream of, or incidental to, an already-failed/secondary operation
    //   (a terminal state reached after a prior failure; a runtime traceback on
    //   a brand-new search; a traceback sitting under an earlier web challenge).
    //   Publishing it as an independent root cause mis-attributes causality.
    //
    //   Evidence (offline, no external model): the confirm-all mock confirms EVERY
    //   verdict, so it cannot demonstrate that a real model would correctly
    //   dismiss these candidates — the mock is the worst case, not a safety proof.
    //   Removing the veto published exactly one extra finding (326 -> 327) that
    //   did not match gold (matched 67 -> 67), precision 0.2055 -> 0.2049 (-0.06pp,
    //   within the 2pp numeric bound) — but structurally the mock cannot certify
    //   semantic safety, so the gate stays.
    const interruptionSafetyGate = providerInterruptionSafetyGate(
      signal,
      verdict,
      isIndependentRoot,
    );
    if (interruptionSafetyGate) {
      return interruptionSafetyGate;
    }
    const policy = signal.reviewPolicy;
    if (verdict.disposition === 'reclassified') {
      // Authorization precedes evidence: a reclassified verdict must name a
      // builtin type this signal is allowed to move to.
      const reclassifyTarget = verdict.categoryKey;
      if (
        !reclassifyTarget ||
        !isFindingType(reclassifyTarget) ||
        !policy.allowedReclassifyTo.includes(reclassifyTarget)
      ) {
        return 'category_not_allowed';
      }
    }
    // Optional declarative per-type requirements (minimum facts, rejectIf).
    // The required-ROLE gate is per FAMILY instead (see below) so a type reused
    // across families does not demand the union of every family's roles.
    const requirements = policy.evidenceRequirements;
    const minimumSupportingFacts = requirements?.minimumSupportingFacts ?? 1;
    if (verdict.supportingFactIds.length < minimumSupportingFacts) {
      return 'missing_evidence';
    }
    const citedRoles = new Set(
      bundle.signalEvidenceLinks
        .filter(
          (link) =>
            link.signalId === verdict.signalId && verdict.supportingFactIds.includes(link.factId),
        )
        .map((link) => link.evidenceRole),
    );
    // Supporting facts the closure marks as counter-evidence (polarity).
    const counterSupportingFacts = new Set(
      bundle.signalEvidenceLinks
        .filter(
          (link) =>
            link.signalId === verdict.signalId &&
            verdict.supportingFactIds.includes(link.factId) &&
            link.polarity === 'contradicting',
        )
        .map((link) => link.factId),
    );
    // Required roles derive from the signal's family closure, not the type's
    // advisory requiredSupportingRoles.
    const familyRequirement = EVIDENCE_REQUIREMENTS.find(
      (candidate) => candidate.family === signal.reviewFamily,
    );
    const requiredRoles =
      familyRequirement?.roles
        .filter((roleSpec) => roleSpec.required)
        .map((roleSpec) => roleSpec.role) ?? [];
    if (requiredRoles.some((role) => !citedRoles.has(role))) {
      return 'missing_required_evidence';
    }

    // Explicit case-level evidence assessment. A verdict publishes
    // only when the model closed the assessment: no evidence is still missing,
    // the strongest normal explanation was checked and ruled out, and the direct
    // evidence is sufficient. A legacy response omits this block, so the parser
    // leaves it OPEN and these checks fail closed here.
    if (verdict.evidence.missingFactIds.length > 0) return 'incomplete_evidence';
    if (!verdict.evidence.normalExplanationRuledOut) return 'normal_explanation_unruled';
    if (verdict.evidence.evidenceSufficiency !== 'sufficient') return 'insufficient_evidence';

    // Context v1's declarative reject predicates remain unchanged.
    if (requirements) {
      const supporting = new Set(verdict.supportingFactIds);
      for (const condition of requirements.rejectIf) {
        if (condition.kind === 'overlapping_support_and_counter') {
          if (verdict.contradictingFactIds.some((factId) => supporting.has(factId))) {
            return 'reject_condition_hit';
          }
        } else if (condition.kind === 'support_fact_is_counter_evidence') {
          if (verdict.supportingFactIds.some((factId) => counterSupportingFacts.has(factId))) {
            return 'reject_condition_hit';
          }
        }
      }
    }

    if (PARENT_ROLES.has(verdict.causalRole)) {
      if (!verdict.parentSignalId) return 'missing_parent';
      if (
        verdict.parentSignalId === verdict.signalId ||
        !bundleSignalIds.has(verdict.parentSignalId)
      ) {
        return 'invalid_parent';
      }
    }
    return 'ok';
  });

  // Parent-cycle detection over signalId links.
  const parentOf = new Map<string, string>();
  verdicts.forEach((verdict, index) => {
    if (reasons[index] !== 'ok') return;
    if (PARENT_ROLES.has(verdict.causalRole) && verdict.parentSignalId) {
      parentOf.set(verdict.signalId, verdict.parentSignalId);
    }
  });
  const cyclic = detectCyclicNodes(parentOf);
  for (let index = 0; index < verdicts.length; index += 1) {
    if (cyclic.has(verdicts[index]!.signalId)) reasons[index] = 'cycle';
  }

  return verdicts.map((verdict, index) => {
    const reason = reasons[index]!;
    if (reason !== 'ok') return { admitted: false, reason } as ReviewAdmission;
    const signal = signalById.get(verdict.signalId)!;
    return { admitted: true, reason, draft: compileFindingDraft(verdict, signal) };
  });
}

/**
 * Provider-interruption root-cause safety gates.
 *
 * These three conditions were mechanical hard rejects in admission. They are now
 * classified here as a pure, testable predicate so the same structural conditions
 * can be (a) surfaced to the model review/prompt as candidate rejections instead
 * of vetoing, and (b) regression-tested. The caller decides whether to enforce.
 */
export function providerInterruptionSafetyGate(
  signal: ReviewSignalView,
  verdict: SignalVerdict,
  isIndependentRoot: boolean,
): ReviewRejectionReason | null {
  if (signal.reviewFamily !== 'provider_interruption') return null;
  const facts = signal.facts;
  if (
    facts.terminalOnly === true &&
    facts.occurredAfterFailure === true &&
    facts.requiredForGoal !== true &&
    facts.earlierWebChallengePresent !== true &&
    facts.interruptionEvidenceKind !== 'direct_error' &&
    facts.priorFailureSameOperation !== false &&
    isIndependentRoot
  ) {
    return 'terminal_interruption_after_failure';
  }
  if (
    facts.interruptionEvidenceKind === 'runtime_traceback' &&
    facts.earlierWebChallengePresent !== true &&
    facts.interruptedOperationIsNewSearch === true &&
    Number(facts.blockedOperationPriorTurnCount ?? 0) > 1 &&
    facts.requiredForGoal !== true &&
    isIndependentRoot
  ) {
    return 'runtime_traceback_on_late_new_search';
  }
  if (
    facts.interruptionEvidenceKind === 'runtime_traceback' &&
    facts.earlierWebChallengePresent === true &&
    verdict.causalRole === 'root_cause'
  ) {
    return 'terminal_traceback_with_earlier_challenge';
  }
  return null;
}

/**
 * Compile a validated verdict into the mechanical finding draft. The model
 * supplies the statement; forced evidence anchors (e.g. an earlier
 * web-challenge node hidden from the model) are derived from the signal facts.
 */
function compileFindingDraft(verdict: SignalVerdict, signal: ReviewSignalView): FindingDraft {
  const forcedEvidenceEventIds =
    signal.reviewFamily === 'provider_interruption' &&
    typeof signal.facts.earlierWebChallengeEventId === 'string'
      ? [signal.facts.earlierWebChallengeEventId]
      : [];
  const forcedEvidenceSequences =
    signal.reviewFamily === 'provider_interruption' &&
    signal.facts.earlierWebChallengePresent === true &&
    typeof signal.facts.earlierWebChallengeSequence === 'number'
      ? [signal.facts.earlierWebChallengeSequence]
      : [];
  return {
    ...(verdict.categoryKey && isFindingType(verdict.categoryKey)
      ? { categoryKey: verdict.categoryKey }
      : {}),
    evidenceFactIds: verdict.supportingFactIds,
    contradictingFactIds: verdict.contradictingFactIds,
    causalRole: verdict.causalRole,
    parentSignalId: verdict.parentSignalId,
    statement: verdict.findingStatement,
    ...(verdict.criterionIds?.length ? { criterionIds: verdict.criterionIds } : {}),
    ...(verdict.proofMode ? { proofMode: verdict.proofMode } : {}),
    ...(forcedEvidenceEventIds.length ? { forcedEvidenceEventIds } : {}),
    ...(forcedEvidenceSequences.length ? { forcedEvidenceSequences } : {}),
  };
}

function detectCyclicNodes(parentOf: ReadonlyMap<string, string>): Set<string> {
  const state = new Map<string, 0 | 1 | 2>();
  const cyclic = new Set<string>();
  for (const start of parentOf.keys()) {
    if (state.get(start)) continue;
    const path: string[] = [];
    let current: string | undefined = start;
    while (current && !state.get(current)) {
      state.set(current, 1);
      path.push(current);
      current = parentOf.get(current);
    }
    if (current && state.get(current) === 1) {
      cyclic.add(current);
      for (let index = path.length - 1; index >= 0; index -= 1) {
        cyclic.add(path[index]!);
        if (path[index] === current) break;
      }
    }
    for (const node of path) state.set(node, 2);
  }
  return cyclic;
}
