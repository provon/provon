import type { DiagnosisProfile } from './diagnosis-profile.js';
import { reviewerRunsForProfile } from './diagnosis-profile.js';
import type { ConversationDiagnosisResult } from './types.js';
import type { SignalWithholdReason } from '../signals/types.js';

/**
 * The dual-entry, model-first publication funnel for one diagnosis, derived
 * read-only from the already-computed {@link ConversationDiagnosisResult}. It is
 * layered by publication stage rather than one flat field list:
 *
 *   {@link DiagnosisStageCounters.candidate} — who entered.
 *   {@link DiagnosisStageCounters.mechanicalGate} — who the deterministic gate
 *     stopped before review/publication.
 *   {@link DiagnosisStageCounters.publication} — what was finally published as a
 *     confirmed finding or surfaced lead.
 *   {@link DiagnosisStageCounters.review} — optional structured-review outcomes.
 *     This layer is ABSENT entirely for the pure `rule-signals` profile, which
 *     never calls the reviewer; a rule run therefore carries no review counts,
 *     no review error, and no review metadata.
 *
 * Candidates enter through two independent sources and merge before the gate:
 * rule-emitted candidates plus globally-discovered candidates the post gate
 * admitted. The merged pool then flows through the mechanical gate and, under
 * the reviewed-diagnosis profile, the structured model review.
 */

/** Who entered the funnel. */
export interface DiagnosisFunnelCandidate {
  /** Entry 1: candidates emitted by the deterministic rule/detector sweep. */
  ruleCount: number;
  /** Entry 2: global model-discovery candidates admitted by the post gate. */
  modelDiscoveredCount: number;
  /** Deduped union entering the gate. == ruleCount + modelDiscoveredCount. */
  mergedCount: number;
}

/** Who the deterministic mechanical gate stopped. */
export interface DiagnosisFunnelMechanicalGate {
  /** Candidates stopped by the score/confidence/evidence/impact/corroboration gate. */
  filteredCount: number;
  /** Candidates that cleared the gate. == candidate.mergedCount - filteredCount. */
  verifiedCount: number;
  /**
   * Weak one-event lexical leads withheld for insufficient corroboration (a named
   * subset of {@link filteredCount}). Never surfaced even as a lead.
   */
  weakLeadWithheldCount: number;
  /** Per-reason breakdown of filtered candidates, keyed by stable reason code. */
  withheldReasons: Readonly<Record<string, number>>;
}

/** What was finally published. */
export interface DiagnosisFunnelPublication {
  /** Confirmed findings actually recorded. */
  publishedCount: number;
  /** Confirmed deterministically (baseline path, no model adjudication). */
  deterministicPublishedCount: number;
  /** Credible-but-unclosed leads surfaced to the non-scored tier. */
  leadCount: number;
  /** Per-reason breakdown of surfaced leads. */
  leadReasons: Readonly<Record<string, number>>;
  /** Verified candidates absorbed by causal grouping or the publication cap. */
  postFilteredCount: number;
  /** Per-reason breakdown of explicit rejections (reviewer dismiss/dup + deterministic). */
  rejectionReasons: Readonly<Record<string, number>>;
}

/**
 * Structured-review outcomes. Present only for the reviewed-diagnosis profile;
 * a pure rule-signals run omits this whole layer.
 */
export interface DiagnosisFunnelReview {
  /** Candidates the structured reviewer actually adjudicated. */
  reviewedCount: number;
  /** Candidates the reviewer accepted at review time (pre post-gate). */
  acceptedCount: number;
  /** Reviewer dismissed / duplicated. */
  rejectedCount: number;
  /** Reviewer could not decide / evidence closure failed. */
  abstainedCount: number;
  /** Hard review failures (timeout / provider error / budget). */
  failureCount: number;
  /** Model-accepted candidates the post gate re-withheld afterwards. */
  postGateRejectedCount: number;
  /** Candidates withheld because structured review was unavailable (fail-closed). */
  reviewUnavailableCount: number;
  usedModelReview: boolean;
  usedCachedReview: boolean;
  reviewerRefCount: number;
  /** Terminal review error, when the whole review execution failed closed. */
  error: string | null;
}

export interface DiagnosisStageCounters {
  /**
   * The diagnosis profile this funnel ran under. Per-case it is a
   * {@link DiagnosisProfile}; the aggregate reports `mixed` when summed runs
   * disagreed. Never defaulted to inflate the profile.
   */
  profile: DiagnosisProfile | 'mixed';
  candidate: DiagnosisFunnelCandidate;
  mechanicalGate: DiagnosisFunnelMechanicalGate;
  publication: DiagnosisFunnelPublication;
  /** Structured-review outcomes; absent for the pure rule-signals profile. */
  review?: DiagnosisFunnelReview;
}

/**
 * Withhold reasons the mechanical gate applies *before* a candidate is ever
 * considered for publication or review. These never reach the reviewer.
 */
const MECHANICAL_WITHOLD_REASONS: ReadonlySet<SignalWithholdReason> = new Set([
  'recovered',
  'score_below_min',
  'confidence_below_min',
  'no_precise_evidence',
  'no_terminal_impact',
  'rule_confidence_below_min',
  'insufficient_corroboration',
]);

/**
 * Withhold reasons that happen *after* a candidate cleared the mechanical gate:
 * it was verified, then absorbed by causal grouping or capped out.
 */
const POST_ADMISSION_REASONS: ReadonlySet<SignalWithholdReason> = new Set([
  'causal_parent_not_published',
  'publication_cap',
]);

function bump(bucket: Record<string, number>, key: string): void {
  bucket[key] = (bucket[key] ?? 0) + 1;
}

function mergeCounts(
  into: Record<string, number>,
  from: Readonly<Record<string, number>> | undefined,
): void {
  if (!from) return;
  for (const [key, count] of Object.entries(from)) {
    into[key] = (into[key] ?? 0) + count;
  }
}

function emptyCandidate(): DiagnosisFunnelCandidate {
  return { ruleCount: 0, modelDiscoveredCount: 0, mergedCount: 0 };
}

function emptyMechanicalGate(): DiagnosisFunnelMechanicalGate {
  return { filteredCount: 0, verifiedCount: 0, weakLeadWithheldCount: 0, withheldReasons: {} };
}

function emptyPublication(): DiagnosisFunnelPublication {
  return {
    publishedCount: 0,
    deterministicPublishedCount: 0,
    leadCount: 0,
    leadReasons: {},
    postFilteredCount: 0,
    rejectionReasons: {},
  };
}

function emptyReview(): DiagnosisFunnelReview {
  return {
    reviewedCount: 0,
    acceptedCount: 0,
    rejectedCount: 0,
    abstainedCount: 0,
    failureCount: 0,
    postGateRejectedCount: 0,
    reviewUnavailableCount: 0,
    usedModelReview: false,
    usedCachedReview: false,
    reviewerRefCount: 0,
    error: null,
  };
}

/**
 * Derive the layered publication funnel + audit buckets from a diagnosis result.
 * Pure and side-effect free: it never re-runs detection or review, and never
 * touches the gateway. Callers (CLI, eval runner, production telemetry) reuse
 * the same derivation so the numbers reconcile everywhere.
 *
 * Model-stage buckets are read directly from the retained
 * {@link ReviewAuditCounters}, the single source of truth for which candidates
 * actually reached the model boundary.
 */
export function summarizeDiagnosisFunnel(
  result: Pick<
    ConversationDiagnosisResult,
    | 'signalAssessments'
    | 'findings'
    | 'reviewError'
    | 'usedModelReview'
    | 'usedCachedReview'
    | 'reviewerRefs'
    | 'reviewAudit'
    | 'discoveredCandidateCount'
  > & {
    profile?: DiagnosisProfile;
  },
): DiagnosisStageCounters {
  const profile: DiagnosisProfile = result.profile ?? 'reviewed-diagnosis';
  const candidate: DiagnosisFunnelCandidate = {
    ruleCount: 0,
    modelDiscoveredCount: result.discoveredCandidateCount,
    mergedCount: 0,
  };
  const gate: DiagnosisFunnelMechanicalGate = emptyMechanicalGate();
  const publication: DiagnosisFunnelPublication = {
    ...emptyPublication(),
    publishedCount: result.findings.filter((f) => f.status === 'confirmed').length,
  };

  // The review layer is present only when the profile actually runs structured
  // review. A pure rule-signals run omits it entirely.
  const reviewRuns = reviewerRunsForProfile(profile);
  const review: DiagnosisFunnelReview | undefined = reviewRuns ? emptyReview() : undefined;

  // Model-stage buckets are sourced from the retained review audit, the single
  // source of truth for who actually entered the model boundary. Closure-failed
  // candidates (withheld before the bundle) are counted as abstained but NOT as
  // reviewed: they never reached the model.
  const audit = result.reviewAudit;
  const candidatesDiscovered = audit?.candidatesDiscovered ?? result.signalAssessments.length;
  const candidatesSentToReview = audit?.candidatesSentToReview ?? 0;
  const modelAcceptedAtReview = audit?.accepted ?? 0;
  candidate.ruleCount = candidatesDiscovered;
  // Accepted candidates that survived the post gate and became findings.
  let finalReviewPublishedCount = 0;

  for (const assessment of result.signalAssessments) {
    const decision = assessment.decision;
    if (decision.status === 'confirmed') {
      if (decision.source === 'deterministic') {
        publication.deterministicPublishedCount += 1;
      } else {
        finalReviewPublishedCount += 1;
      }
      continue;
    }
    if (decision.status === 'lead') {
      publication.leadCount += 1;
      bump(publication.leadReasons, decision.reason);
      continue;
    }
    if (decision.status === 'rejected') {
      bump(publication.rejectionReasons, decision.reason);
      continue;
    }

    // withheld
    const reason = decision.reason;
    if (reason === 'insufficient_corroboration') {
      gate.filteredCount += 1;
      gate.weakLeadWithheldCount += 1;
      bump(gate.withheldReasons, reason);
      continue;
    }
    if (MECHANICAL_WITHOLD_REASONS.has(reason)) {
      gate.filteredCount += 1;
      bump(gate.withheldReasons, reason);
      continue;
    }
    if (reason === 'model_review_unavailable') {
      // A candidate the review boundary never closed under the reviewed-diagnosis profile.
      if (review) review.reviewUnavailableCount += 1;
      continue;
    }
    if (POST_ADMISSION_REASONS.has(reason)) {
      publication.postFilteredCount += 1;
      continue;
    }
    // Review-outcome buckets (rejected / abstained / failure) come from the
    // audit below, keyed to candidatesSentToReview. Do not double-count them.
  }

  if (review) {
    review.rejectedCount = audit?.rejected ?? 0;
    review.abstainedCount = audit?.abstained ?? 0;
    review.failureCount = audit?.failures ?? 0;
    review.reviewedCount = candidatesSentToReview;
    review.acceptedCount = modelAcceptedAtReview;
    review.postGateRejectedCount = Math.max(0, modelAcceptedAtReview - finalReviewPublishedCount);
    review.usedModelReview = result.usedModelReview;
    review.usedCachedReview = result.usedCachedReview;
    review.reviewerRefCount = result.reviewerRefs.length;
    review.error = result.reviewError ?? null;
  }

  gate.verifiedCount = candidate.ruleCount - gate.filteredCount;

  // Entry-2 discoveries are already deduped against rule-admitted candidates by
  // the discovery post gate, so the merged pool is the arithmetic union.
  candidate.mergedCount = candidate.ruleCount + candidate.modelDiscoveredCount;

  return {
    profile,
    candidate,
    mechanicalGate: gate,
    publication,
    ...(review ? { review } : {}),
  };
}

/** Sum funnel counters across several diagnoses (cases, rules, or runs). */
export function sumDiagnosisFunnels(
  items: readonly DiagnosisStageCounters[],
): DiagnosisStageCounters {
  const candidate = emptyCandidate();
  const gate = emptyMechanicalGate();
  const publication = emptyPublication();
  // Metadata is not summed; the non-null union of runs is reported instead.
  let review: DiagnosisFunnelReview | undefined;
  const profiles = new Set<DiagnosisStageCounters['profile']>();

  for (const item of items) {
    candidate.ruleCount += item.candidate.ruleCount;
    candidate.modelDiscoveredCount += item.candidate.modelDiscoveredCount;
    candidate.mergedCount += item.candidate.mergedCount;

    gate.filteredCount += item.mechanicalGate.filteredCount;
    gate.verifiedCount += item.mechanicalGate.verifiedCount;
    gate.weakLeadWithheldCount += item.mechanicalGate.weakLeadWithheldCount;
    mergeCounts(gate.withheldReasons, item.mechanicalGate.withheldReasons);

    publication.publishedCount += item.publication.publishedCount;
    publication.deterministicPublishedCount += item.publication.deterministicPublishedCount;
    publication.leadCount += item.publication.leadCount;
    publication.postFilteredCount += item.publication.postFilteredCount;
    mergeCounts(publication.leadReasons, item.publication.leadReasons);
    mergeCounts(publication.rejectionReasons, item.publication.rejectionReasons);

    if (item.review) {
      review ??= emptyReview();
      review.reviewedCount += item.review.reviewedCount;
      review.acceptedCount += item.review.acceptedCount;
      review.rejectedCount += item.review.rejectedCount;
      review.abstainedCount += item.review.abstainedCount;
      review.failureCount += item.review.failureCount;
      review.postGateRejectedCount += item.review.postGateRejectedCount;
      review.reviewUnavailableCount += item.review.reviewUnavailableCount;
      review.reviewerRefCount += item.review.reviewerRefCount;
      review.usedModelReview ||= item.review.usedModelReview;
      review.usedCachedReview ||= item.review.usedCachedReview;
      if (item.review.error && !review.error) review.error = item.review.error;
    }

    profiles.add(item.profile);
  }

  // Preserve the actual diagnosis profile: an aggregate of identical runs reports
  // that mode; mixed runs are reported explicitly rather than collapsed.
  const profile: DiagnosisStageCounters['profile'] =
    profiles.size === 0 ? 'reviewed-diagnosis' : profiles.size === 1 ? [...profiles][0]! : 'mixed';

  return {
    profile,
    candidate,
    mechanicalGate: gate,
    publication,
    ...(review ? { review } : {}),
  };
}

/**
 * Flatten the funnel into flat telemetry span attributes (numbers/bools/strings)
 * for {@link AnalysisRunTelemetryAttributes}. Kept flat and prefixed so the
 * counters survive OTel attribute serialization. Review-scoped attributes are
 * emitted only when the run actually exercised structured review, so a pure
 * rule-signals run leaves no review telemetry attributes at all.
 */
export function diagnosisFunnelTelemetryAttributes(
  counters: DiagnosisStageCounters,
): Record<string, number | boolean | string> {
  const attributes: Record<string, number | boolean | string> = {
    'diagnostics.diagnosis_profile': counters.profile,
    // candidate layer
    'diagnostics.rule_candidate_count': counters.candidate.ruleCount,
    'diagnostics.model_discovered_candidate_count': counters.candidate.modelDiscoveredCount,
    'diagnostics.merged_candidate_count': counters.candidate.mergedCount,
    // mechanical gate layer
    'diagnostics.mechanical_filtered_count': counters.mechanicalGate.filteredCount,
    'diagnostics.deterministically_verified_count': counters.mechanicalGate.verifiedCount,
    'diagnostics.weak_lead_withheld_count': counters.mechanicalGate.weakLeadWithheldCount,
    // publication layer
    'diagnostics.published_finding_count': counters.publication.publishedCount,
    'diagnostics.deterministic_published_count': counters.publication.deterministicPublishedCount,
    'diagnostics.lead_count': counters.publication.leadCount,
    'diagnostics.post_filtered_count': counters.publication.postFilteredCount,
    ...Object.fromEntries(
      Object.entries(counters.publication.rejectionReasons).map(([reason, count]) => [
        `diagnostics.rejection_reason.${reason}`,
        count,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(counters.publication.leadReasons).map(([reason, count]) => [
        `diagnostics.lead_reason.${reason}`,
        count,
      ]),
    ),
  };

  if (counters.review) {
    const review = counters.review;
    Object.assign(attributes, {
      'diagnostics.model_reviewed_count': review.reviewedCount,
      'diagnostics.model_accepted_count': review.acceptedCount,
      'diagnostics.rejected_count': review.rejectedCount,
      'diagnostics.abstained_count': review.abstainedCount,
      'diagnostics.failure_count': review.failureCount,
      'diagnostics.post_gate_rejected_count': review.postGateRejectedCount,
      'diagnostics.model_review_unavailable_count': review.reviewUnavailableCount,
      'diagnostics.used_model_review': review.usedModelReview,
      'diagnostics.used_cached_review': review.usedCachedReview,
      ...(review.error ? { 'diagnostics.model_review_error': review.error } : {}),
    });
  }

  return attributes;
}
