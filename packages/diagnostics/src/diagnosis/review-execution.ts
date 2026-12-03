import { REVIEW_BUNDLE_POLICY_VERSION, REVIEW_REQUEST_SCHEMA_VERSION } from '../versions.js';
import type { ReviewBundle } from '../review/schema.js';
import type { DiagnosticCatalog } from '../detectors/catalog.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import { MODEL_REVIEW_REASON_PREFIX } from '../signals/types.js';
import type { EvaluatedSignal, SignalWithholdReason } from '../signals/types.js';
import type { ReviewOutput } from '../review/review-response.js';
import type { SignalReviewer } from '../review/schema.js';
import type { ConversationDiagnosisOptions } from './types.js';
import type { ReviewCache } from './review-cache.js';
import { buildReviewContext } from '../review/context-builder.js';
import { projectToReviewSignals } from '../review/signal-projection.js';
import { buildStructuralRelations } from '../review/structural-relations.js';
import { admitReviewVerdicts } from '../review/admission.js';
import { hashReviewKey } from './diagnosis-identity.js';
import { lead, withheld } from './signal-decision.js';
import type { DiagnosticSignal } from '../signals/types.js';

/**
 * Whether an unclosed lexical lead cites an independent event (different from
 * the anchor) that corroborates the suspected problem, so it may stay visible
 * when no reviewer is wired.
 */
function hasCorroboratingEvidence(signal: DiagnosticSignal): boolean {
  const anchorEventId = signal.anchor?.eventId ?? signal.evidenceRefs[0]?.eventId ?? null;
  return signal.evidenceRefs.some((ref) => ref.eventId && ref.eventId !== anchorEventId);
}
import {
  classifyReviewFailure,
  emptyReviewAudit,
  raceReviewWithTimeout,
  recordReviewFailure,
  type ReviewAuditCounters,
} from './review-audit.js';
import { admitDiscoveries } from '../review/discovery-admission.js';
import type { DetectorEnvironment } from '../detectors/types.js';
import { applyReviewVerdicts } from './review-results.js';
import { materializeDiscoveries } from './discovery-results.js';

export interface ReviewExecutionResult {
  reviewerRefs: string[];
  usedCachedReview: boolean;
  usedModelReview: boolean;
  reviewError: string | null;
  reviewAbstentions: number;
  /** Bundles built but not consumed in-process (external reviewer replay). */
  reviewRequests: ReviewBundle[];
  /** ReviewOutput.metadata carried out for audit (model/provider/reason). */
  reviewMetadata: Record<string, unknown>;
  /** Fail-closed audit counters; retained even when findings is empty. */
  audit: ReviewAuditCounters;
  /**
   * Findings discovered globally by the model that survived the deterministic
   * post gate. Materialized as published review assessments so they join causal
   * grouping / root selection on equal footing with rule-reviewed signals.
   */
  discoveredSignals: EvaluatedSignal[];
  /** Raw number of discovery proposals the model returned (Entry-2 inflow). */
  discoveryProposedCount: number;
  /** Number of proposals admitted by the deterministic post gate. */
  discoveriesAdmittedCount: number;
}

export interface ReviewExecutionDeps {
  reviewer: SignalReviewer<unknown> | null;
  reviewContext: unknown;
  reviewCache: ReviewCache;
}

/**
 * Mechanical withhold reasons whose candidates are still projected as HINTS into
 * the global model call (with a `rejected` deterministic verdict) — the model
 * must see them and their counter-evidence rather than being entry-gated.
 */
type MechanicalWithholdReason =
  | 'recovered'
  | 'score_below_min'
  | 'confidence_below_min'
  | 'no_precise_evidence'
  | 'no_terminal_impact'
  | 'rule_confidence_below_min';

const MECHANICAL_HINT_REASONS: ReadonlySet<MechanicalWithholdReason> = new Set([
  'recovered',
  'score_below_min',
  'confidence_below_min',
  'no_precise_evidence',
  'no_terminal_impact',
  'rule_confidence_below_min',
]);

/** Review only mechanically qualified signals whose current decision is `review`. */
export async function executeReview(input: {
  candidates: EvaluatedSignal[];
  catalog: DiagnosticCatalog;
  trajectory: DiagnosticTrajectory;
  options: ConversationDiagnosisOptions;
  diagnosisInputHash: string;
  deps: ReviewExecutionDeps;
  /** Detector environment, forwarded to the discovery post gate. */
  env: DetectorEnvironment;
}): Promise<ReviewExecutionResult> {
  const audit = emptyReviewAudit();
  audit.candidatesDiscovered = input.candidates.length;
  audit.candidatesMechanicallyRejected = input.candidates.filter(
    (a) =>
      a.decision.status === 'withheld' &&
      !a.decision.reason.startsWith(MODEL_REVIEW_REASON_PREFIX) &&
      !a.pendingReview,
  ).length;

  // Review-eligible candidates PLUS deterministically rejected/inconclusive
  // candidates all enter the SAME single global model call as hints. The
  // deterministic verdict (verified/inconclusive/rejected) and its evidence /
  // counter-evidence are context only; they never gate model visibility.
  const reviewCandidates = input.candidates.filter((assessment) => assessment.pendingReview);
  const mechanicalHints = input.candidates.filter(
    (assessment) =>
      assessment.decision.status === 'withheld' &&
      MECHANICAL_HINT_REASONS.has(assessment.decision.reason as MechanicalWithholdReason),
  );
  const mechanicalHintIds = new Set(mechanicalHints.map((a) => a.signal.id));
  const hintAssessments = [...reviewCandidates, ...mechanicalHints];
  // `candidatesSentToReview` is finalized below to the hints that actually enter
  // the built bundle (closure-solved); closure-failed hints never reach the model
  // and are reconciled as abstentions separately.
  audit.candidatesSentToReview = 0;

  const out: ReviewExecutionResult = {
    reviewerRefs: [],
    usedCachedReview: false,
    usedModelReview: false,
    reviewError: null,
    reviewAbstentions: 0,
    reviewRequests: [],
    reviewMetadata: {},
    audit,
    discoveredSignals: [],
    discoveryProposedCount: 0,
    discoveriesAdmittedCount: 0,
  };

  // rule-signals never enters the reviewer. Under reviewed-diagnosis the internal
  // discovery policy decides whether we only adjudicate rule candidates (a clean
  // trajectory makes no call) or also discover over the whole trajectory (always
  // one call).
  const profile = input.options.profile ?? 'reviewed-diagnosis';
  if (profile !== 'reviewed-diagnosis') return out;

  const discoveryPolicy = input.options.reviewerDiscoveryPolicy ?? 'candidates_only';
  const globalDiscovery = discoveryPolicy === 'whole_trajectory';
  // The call is warranted only when a rule candidate needs adjudication or the
  // policy extends to whole-trajectory discovery. With no candidate and
  // candidates_only there is nothing to decide; mechanical hints keep their
  // deterministic withhold and never trigger a call alone.
  if (!globalDiscovery && reviewCandidates.length === 0) return out;

  const projected = hintAssessments.length
    ? projectToReviewSignals(
        hintAssessments.map((assessment) => assessment.signal),
        input.catalog,
        input.trajectory,
      )
    : [];
  annotateDeterministicVerdict(projected, reviewCandidates, mechanicalHints);

  // Build the review context. With zero rule closures it still materializes
  // whole-trajectory boundary facts so the model can cite evidence while
  // discovering a finding no rule hinted at.
  const reviewContext = buildReviewContext(projected, input.trajectory);
  if (!reviewContext) {
    // No citable facts at all (an empty trajectory): nothing to review or to
    // discover. Review-eligible hints close-fail; mechanical hints keep their
    // mechanical withhold. Finish clean.
    for (const assessment of reviewCandidates) {
      assessment.decision = withheld('proof_not_closed');
      assessment.pendingReview = false;
      out.reviewAbstentions += 1;
      audit.abstained += 1;
    }
    return out;
  }

  const closedIds = new Set(reviewContext.factIdsBySignal.keys());
  const bundleCandidates = hintAssessments.filter((assessment) =>
    closedIds.has(assessment.signal.id),
  );
  const closureFailedCandidates = hintAssessments.filter(
    (assessment) => !closedIds.has(assessment.signal.id),
  );
  const bundleReviewCandidates = reviewCandidates.filter((assessment) =>
    closedIds.has(assessment.signal.id),
  );
  audit.candidatesSentToReview = bundleCandidates.length;

  // Closure-failed hints are adjudicated here, exactly once, and never enter the
  // bundle. Review-eligible hints become evidence-closure abstentions; mechanical
  // hints simply keep their existing mechanical withhold.
  for (const assessment of closureFailedCandidates) {
    if (mechanicalHintIds.has(assessment.signal.id)) continue;
    assessment.decision = withheld('proof_not_closed');
    assessment.pendingReview = false;
    out.reviewAbstentions += 1;
    audit.abstained += 1;
  }

  const bundleSignals = projected.filter((signal) => closedIds.has(signal.signalId));
  // Every review candidate failed evidence closure, so nothing the model can
  // adjudicate reached the bundle; with discovery disabled the call has no
  // purpose. Closure abstentions were recorded above.
  if (!globalDiscovery && bundleReviewCandidates.length === 0) return out;

  const bundle: ReviewBundle = {
    conversationId: input.trajectory.conversationId,
    taskCriteria: reviewContext.taskCriteria,
    facts: reviewContext.facts,
    trajectoryContext: reviewContext.trajectoryContext,
    signals: bundleSignals,
    signalEvidenceLinks: reviewContext.evidenceLinks,
    structuralRelations: buildStructuralRelations(bundleSignals, reviewContext),
    policyVersion: REVIEW_BUNDLE_POLICY_VERSION,
    // One structured call: adjudicate the rule hints and, under whole-trajectory
    // discovery, also discover over the full normalized trajectory.
    discoveryPolicy,
    discoverableCategories: globalDiscovery
      ? input.catalog
          .list()
          .filter(
            (definition) =>
              !input.options.categoryKeys || input.options.categoryKeys.includes(definition.type),
          )
          .map((definition) => ({
            type: definition.type,
            label: definition.label,
            description: definition.description,
          }))
      : [],
  };

  if (!input.deps.reviewer) {
    out.reviewError = 'model_review_unavailable';
    out.reviewRequests = [bundle];
    out.reviewAbstentions += failReviewCandidates(bundleCandidates, 'model_review_unavailable');
    recordReviewFailure(audit, 'missing_reviewer', bundleCandidates.length);
    return out;
  }

  out.usedModelReview = true;
  let review: ReviewOutput;
  try {
    const cacheKey = hashReviewKey({
      diagnosisInputHash: input.diagnosisInputHash,
      model: input.options.reviewModel ?? null,
      schemaVersion: REVIEW_REQUEST_SCHEMA_VERSION,
      bundlePolicyVersion: REVIEW_BUNDLE_POLICY_VERSION,
    });
    const cached = input.deps.reviewCache.get(cacheKey);
    if (cached) {
      review = cached;
      out.usedCachedReview = true;
      audit.cachedReviewHits += 1;
    } else {
      audit.reviewCalls += 1;
      review = await raceReviewWithTimeout(
        input.deps.reviewer.evaluate(
          { bundle, model: input.options.reviewModel ?? null },
          input.deps.reviewContext,
        ),
        input.options.reviewTimeoutMs ?? 0,
      );
      input.deps.reviewCache.set(cacheKey, review);
    }
  } catch (error) {
    out.reviewError = error instanceof Error ? error.message : String(error);
    out.reviewAbstentions += failReviewCandidates(bundleCandidates, 'model_review_error');
    const kind = classifyReviewFailure({ error });
    recordReviewFailure(audit, kind ?? 'exception', bundleCandidates.length);
    return out;
  }

  out.reviewerRefs = review.reviewerRefs;
  out.reviewMetadata = { ...review.metadata };
  out.reviewError = review.error ?? null;

  // A provider/model execution failure is hard: it must fail closed and be
  // counted as a failure, never confused with a model that deliberately abstained.
  const failureKind = classifyReviewFailure({ error: null, reviewMetadata: review.metadata });
  if (out.reviewError || failureKind) {
    out.reviewAbstentions += failReviewCandidates(
      bundleCandidates,
      out.reviewError ? 'model_review_error' : 'model_review_inconclusive',
    );
    recordReviewFailure(audit, failureKind ?? 'exception', bundleCandidates.length);
    return out;
  }

  const admissions = admitReviewVerdicts(review.verdicts, bundle, reviewContext.factIdsBySignal);
  out.reviewAbstentions += applyReviewVerdicts({
    verdicts: review.verdicts,
    admissions,
    candidates: bundleCandidates,
    facts: reviewContext.facts,
    trajectory: input.trajectory,
    mechanicalHintIds,
  });
  // Signals the tiered reviewer could not reach within its escalation budget are
  // not model inconclusive — they were never reviewed. Keep them pending rather
  // than counting them as abstentions.
  out.reviewAbstentions -= applyBudgetExhaustedPending({
    candidates: bundleCandidates,
    metadata: review.metadata,
  });

  // Global discovery: run the deterministic post gate over the model's proposed
  // findings, then materialize the admitted ones as published review assessments
  // BEFORE causal grouping / root selection so they compete on equal footing.
  const admittedSignalIds = new Set(
    bundleCandidates
      .filter((a) => a.decision.status === 'confirmed' && a.decision.source === 'review')
      .map((a) => a.signal.id),
  );
  // Accepted rule findings (final category + cited facts) for deterministic
  // cross-entry dedup against model discoveries.
  const acceptedRuleFindings = bundleCandidates
    .filter((a) => a.decision.status === 'confirmed' && a.decision.source === 'review')
    .map((a) => ({
      categoryKey: a.signal.categoryKey,
      factIds: reviewContext.factIdsBySignal.get(a.signal.id) ?? [],
    }));
  const discoveries = review.discoveries ?? [];
  const discoveryAdmissions = admitDiscoveries(discoveries, {
    bundle,
    catalog: input.catalog,
    conversation: input.trajectory,
    env: input.env,
    admittedSignalIds,
    acceptedRuleFindings,
    diagnosisAssessment: review.diagnosisAssessment,
  });
  const materialized = materializeDiscoveries({
    proposals: discoveries,
    admissions: discoveryAdmissions,
    facts: reviewContext.facts,
    trajectory: input.trajectory,
    catalog: input.catalog,
    admittedSignalIds,
  });
  out.discoveredSignals = materialized.signals;
  out.discoveryProposedCount = discoveries.length;
  out.discoveriesAdmittedCount = materialized.admittedCount;
  audit.accepted += materialized.admittedCount;
  audit.rejected += materialized.postGateRejected;
  audit.abstained += materialized.declined;

  // Tally accept/reject/abstain from the settled bundle candidates only. Closure-
  // failed candidates were already counted above and are excluded here, so every
  // candidate lands in exactly one terminal bucket.
  tallyBundleCandidates(audit, bundleCandidates);

  return out;
}

/**
 * Classify each settled bundle candidate into the accepted/rejected/abstained
 * audit bucket. Closure-failed candidates are reconciled before this runs and
 * must not be passed in, so every candidate lands in exactly one bucket.
 */
function tallyBundleCandidates(
  audit: ReviewAuditCounters,
  bundleCandidates: readonly EvaluatedSignal[],
): void {
  for (const assessment of bundleCandidates) {
    if (assessment.decision.status === 'confirmed' && assessment.decision.source === 'review') {
      audit.accepted += 1;
    } else if (assessment.decision.status === 'rejected') {
      audit.rejected += 1;
    } else if (
      assessment.decision.status === 'withheld' &&
      assessment.decision.reason.startsWith(MODEL_REVIEW_REASON_PREFIX)
    ) {
      audit.abstained += 1;
    }
  }
}

/** Attach the stage-2 deterministic verdict onto each projected view. */
function annotateDeterministicVerdict(
  projected: readonly {
    signalId: string;
    deterministicVerdict: 'verified' | 'inconclusive' | 'rejected';
    deterministicReason: string | null;
  }[],
  reviewCandidates: readonly EvaluatedSignal[],
  mechanicalHints: readonly EvaluatedSignal[],
): void {
  const reviewById = new Map(reviewCandidates.map((a) => [a.signal.id, a]));
  const rejectedById = new Map(
    mechanicalHints.map((a) => [
      a.signal.id,
      a.decision.status === 'withheld' ? a.decision.reason : 'deterministically_rejected',
    ]),
  );
  for (const view of projected) {
    const rejectedReason = rejectedById.get(view.signalId);
    if (rejectedReason !== undefined) {
      view.deterministicVerdict = 'rejected';
      view.deterministicReason = rejectedReason;
      continue;
    }
    const assessment = reviewById.get(view.signalId);
    if (assessment?.pendingReview) {
      // A lexical lead could not be closed by the rules (inconclusive); every
      // other evidence kind is already mechanically established (verified).
      const unresolved = assessment.signal.evidenceKind === 'lexical_lead';
      view.deterministicVerdict = unresolved ? 'inconclusive' : 'verified';
      view.deterministicReason = assessment.signal.evidenceKind;
    } else {
      view.deterministicVerdict = 'verified';
      view.deterministicReason = null;
    }
  }
}

/**
 * Settle a review batch when the model could not provide a usable adjudication
 * (no reviewer, a thrown error, or a provider failure). Mechanically-established
 * candidates are withheld with the failure reason; lexical leads the model never
 * got to review follow the none path — a corroborated lead stays pending, a weak
 * one-event lead is withheld for insufficient corroboration. Returns the number
 * withheld (pending leads excluded) for abstention bookkeeping.
 */
function failReviewCandidates(
  assessments: readonly EvaluatedSignal[],
  reason: SignalWithholdReason,
): number {
  let withheldCount = 0;
  for (const assessment of assessments) {
    assessment.pendingReview = false;
    if (assessment.signal.evidenceKind === 'lexical_lead') {
      if (hasCorroboratingEvidence(assessment.signal)) {
        assessment.decision = lead('review_unavailable');
      } else {
        assessment.decision = withheld('insufficient_corroboration');
        withheldCount += 1;
      }
    } else {
      assessment.decision = withheld(reason);
      withheldCount += 1;
    }
  }
  return withheldCount;
}

/**
 * Re-route signals the tiered reviewer flagged as budget-exhausted: they were
 * never adjudicated, so keep them pending rather than model inconclusive.
 * Returns the number of signals moved.
 */
function applyBudgetExhaustedPending(input: {
  candidates: readonly EvaluatedSignal[];
  metadata: Record<string, unknown>;
}): number {
  const raw = input.metadata.budgetExhaustedSignalIds;
  if (!Array.isArray(raw) || raw.length === 0) return 0;
  const ids = new Set(raw.filter((value): value is string => typeof value === 'string'));
  let count = 0;
  for (const candidate of input.candidates) {
    if (!ids.has(candidate.signal.id)) continue;
    candidate.decision = lead('review_budget_exhausted');
    candidate.pendingReview = false;
    count += 1;
  }
  return count;
}
