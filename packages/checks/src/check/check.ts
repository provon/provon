import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';
import { CONVERSATION_CHECK_POLICY_VERSION } from '../versions.js';
import { reviewerRunsForProfile, type CheckProfile } from './check-profile.js';
import type { ConversationCheckOutcome, FindingSeverity } from '../findings/types.js';
import type { SignalReviewer } from '../review/schema.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { executeReview } from './review-execution.js';
import { noopReviewCache, type ReviewCache } from './review-cache.js';
import { detectSignals } from './detection.js';
import type { ConversationCheckDeps, ConversationCheckResult } from './types.js';
import {
  assignCausalObservationRoles,
  resolveCausalOptions,
  selectRootCause,
  suppressUnpublishedParentConsequences,
} from './causal/root-cause-adjudication.js';
import { projectFindingCandidates } from './finding-candidates/projection.js';
import { assignFindingCandidateTiers } from './finding-candidates/tiering.js';
import { computeCheckConfidence, computeCheckOutcome } from './check-outcome.js';
import { applySeverityOverride, signalThresholdReason } from './signal-normalization.js';
import { hashCheckInput, hashEnvIdentity } from './check-identity.js';
import { clamp01 } from '../findings/severity.js';
import { observationToSignal, cueReviewSignals } from '../detectors/review-bridge.js';
import { checkDetectors } from '../detectors/catalog.js';
import { confirmed, lead, withheld } from './signal-decision.js';

const DEFAULT_MAX_FINDINGS = 3;

/**
 * Check a single conversation end to end.
 *
 * Two-stage architecture (Wave-2 cutover):
 *
 *   Stage 1 — deterministic detection: `runDetectors(registry)` over the projected
 *   trajectory produces closed, objective observations (split into rule-path
 *   `published` vs objectively `withheld`) plus neutral evidence `cues`. There is
 *   no lead tier, no numeric score/confidence gate, and no detection-time causal
 *   propagation on this path.
 *
 *   Stage 2 — publication / review:
 *     - rule-signals profile: every `published` observation is a deterministic
 *       confirmed finding; cues stay bundled and never surface.
 *     - reviewed-check profile: published observations AND neutral cues are
 *       materialized as pending-review candidates for the structured model, then
 *       causal adjudication, root-cause selection and diversity tiering run.
 */
export async function checkConversation<Context = void>(
  input: import('./types.js').ConversationCheckInput,
  deps: ConversationCheckDeps<Context>,
  ...reviewContext: Context extends void ? [] : [context: Context]
): Promise<ConversationCheckResult> {
  const options = input.options ?? {};
  const profile: CheckProfile = options.profile ?? 'reviewed-check';
  const runsReviewed = reviewerRunsForProfile(profile);
  const env = options.env ?? deps.env ?? defaultDetectorEnvironment();

  // Stage 1: project + thin ledger + deterministic detection.
  const { trajectory, detection } = detectSignals(
    { env: deps.env },
    input.trajectory,
    input.options,
  );

  // Merge severity overrides from explicit overrides and per-category policies.
  const severityOverrides: Partial<Record<string, FindingSeverity>> = {
    ...options.severityOverrides,
  };
  for (const [key, policy] of Object.entries(options.categoryPolicies ?? {})) {
    if (policy.severity) severityOverrides[key] = policy.severity;
  }

  const selectedCategoryKeys =
    options.categoryKeys && options.categoryKeys.length > 0 ? new Set(options.categoryKeys) : null;

  // Published observations become rich signals. They are already gated by the
  // detector's objective rules (precise evidence / terminal impact / recovered), so
  // the rule path publishes them directly and the reviewed-check path hands
  // them to the model as verified candidates.
  const observationSignals = detection.published.map((observation) =>
    applySeverityOverride(observationToSignal(observation, trajectory), severityOverrides),
  );
  const reviewCueSignals = cueReviewSignals(detection.cues, checkDetectors, trajectory).filter(
    (signal) => !selectedCategoryKeys || selectedCategoryKeys.has(signal.categoryKey),
  );

  const thresholdsFor = (signal: EvaluatedSignal['signal']) => {
    const policy = options.categoryPolicies?.[signal.categoryKey];
    return {
      minScore: policy?.minScore ?? options.minScore,
      minConfidence: policy?.minCheckConfidence ?? options.minCheckConfidence,
    };
  };

  const objectiveWithheldAssessments: EvaluatedSignal[] = detection.withheld.map((observation) => ({
    signal: applySeverityOverride(observationToSignal(observation, trajectory), severityOverrides),
    decision: withheld(observation.gateReason ?? 'proof_not_closed'),
    observationRole: 'independent',
    rootSignalId: null,
    pendingReview: false,
  }));

  const thresholdGatedAssessments: EvaluatedSignal[] = [];

  let signalAssessments: EvaluatedSignal[];
  if (!runsReviewed) {
    // RULE PATH: closed, gated observations are confirmed findings unless the
    // effective score/confidence policy withholds them. Objective gate failures
    // remain in the assessment stream so --include-assessments can explain them.
    signalAssessments = observationSignals.map((signal) => {
      const thresholdReason = signalThresholdReason(signal, thresholdsFor(signal));
      return {
        signal,
        decision: thresholdReason ? withheld(thresholdReason) : confirmed('deterministic'),
        observationRole: 'independent',
        rootSignalId: null,
        pendingReview: false,
      };
    });
  } else {
    // REVIEW SURFACE: neutral cues become de-duplicated lexical review candidates
    // routed under the emitting detector's static review lens. Observations and cues
    // are provisional; the structured model resolves every one of them.
    const cueSignals = reviewCueSignals.map((signal) =>
      applySeverityOverride(signal, severityOverrides),
    );

    const reviewableSignals = [...observationSignals, ...cueSignals].filter((signal) => {
      const scoreReason = signalThresholdReason(signal, {
        minScore: thresholdsFor(signal).minScore,
      });
      if (!scoreReason) return true;
      thresholdGatedAssessments.push({
        signal,
        decision: withheld(scoreReason),
        observationRole: 'independent',
        rootSignalId: null,
        pendingReview: false,
      });
      return false;
    });

    signalAssessments = reviewableSignals.map((signal) => ({
      signal,
      // Provisional disposition; review execution overwrites every reached candidate.
      decision: lead('review_inconclusive', signal.handoff),
      observationRole: 'independent',
      rootSignalId: null,
      pendingReview: true,
    }));
  }

  const checkInputHash = hashCheckInput({
    trajectory,
    options: {
      ...options,
      envIdentity: options.envIdentity ?? hashEnvIdentity(env),
    },
    minScore: clamp01(options.minScore ?? 0.25),
  });

  const reviewCache: ReviewCache = deps.reviewCache ?? noopReviewCache;
  const reviewResult = await executeReview({
    candidates: signalAssessments,
    catalog: deps.catalog,
    trajectory,
    options,
    checkInputHash,
    env,
    deps: {
      reviewer: (deps.reviewer ?? null) as SignalReviewer<unknown> | null,
      reviewContext: reviewContext[0],
      reviewCache,
    },
  });

  // Model-discovered findings join the candidate pool on equal footing with
  // rule-reviewed signals.
  signalAssessments.push(
    ...reviewResult.discoveredSignals.map((assessment) => ({
      ...assessment,
      signal: applySeverityOverride(assessment.signal, severityOverrides),
    })),
  );

  // Review may revise scores/confidence, so enforce the full policy once on the
  // final confirmed candidate set. Gated and objective-withheld assessments are
  // retained for output but never enter causal adjudication or findings.
  for (const assessment of signalAssessments) {
    if (assessment.decision.status !== 'confirmed') continue;
    const thresholdReason = signalThresholdReason(
      assessment.signal,
      thresholdsFor(assessment.signal),
    );
    if (thresholdReason) assessment.decision = withheld(thresholdReason);
  }
  signalAssessments.push(...thresholdGatedAssessments, ...objectiveWithheldAssessments);

  // Causal adjudication, root-cause selection and diversity tiering are reviewed
  // pipeline stages. rule-signals emits flat findings: it keeps only the pure
  // orphan-consequence suppression (detected observations declare no causedBy, so
  // this is a no-op for them) and builds no graph / labels no roles / tiers.
  let reviewedRoot: EvaluatedSignal | null = null;
  if (runsReviewed) {
    const causalOptions = resolveCausalOptions(deps.catalog, options);
    assignCausalObservationRoles(signalAssessments, causalOptions);
    reviewedRoot = selectRootCause(signalAssessments);
    assignFindingCandidateTiers(
      signalAssessments,
      options.maxPromotedFindings ?? DEFAULT_MAX_FINDINGS,
      reviewedRoot?.signal.id ?? null,
    );
  } else {
    suppressUnpublishedParentConsequences(signalAssessments);
  }
  const outcome: ConversationCheckOutcome = computeCheckOutcome(trajectory, signalAssessments);
  const confidence = computeCheckConfidence(signalAssessments);
  const { findings, causalRelations } = projectFindingCandidates({
    assessments: signalAssessments,
    trajectory,
    window: input.window,
    emitCausalRelations: runsReviewed,
    check: {
      policyVersion: CONVERSATION_CHECK_POLICY_VERSION,
      checkInputHash,
      outcome,
      confidence,
      reviewerRefs: reviewResult.reviewerRefs,
      usedModelReview: reviewResult.usedModelReview,
      usedCachedReview: reviewResult.usedCachedReview,
      reviewError: reviewResult.reviewError,
      reviewAudit: reviewResult.audit,
      reviewMetadata: reviewResult.reviewMetadata,
      coverage: trajectory.coverage,
      checkTrajectoryVersion: trajectory.version,
    },
  });
  const rootFinding = reviewedRoot
    ? (findings.find(
        (finding) =>
          finding.categoryKey === reviewedRoot.signal.categoryKey &&
          finding.signalSignature === reviewedRoot.signal.signalSignature,
      ) ?? null)
    : null;

  return {
    checkInputHash,
    outcome,
    confidence,
    rootCauseFindingId: rootFinding?.id ?? null,
    reviewerRefs: reviewResult.reviewerRefs,
    usedCachedReview: reviewResult.usedCachedReview,
    usedModelReview: reviewResult.usedModelReview,
    reviewError: reviewResult.reviewError,
    reviewAbstentions: reviewResult.reviewAbstentions,
    reviewRequests: reviewResult.reviewRequests,
    reviewAudit: reviewResult.audit,
    reviewMetadata: reviewResult.reviewMetadata,
    profile,
    discoveredCandidateCount: reviewResult.discoveredSignals.length,
    modelDiscoveredCandidateCount: reviewResult.discoveryProposedCount,
    signalAssessments,
    findings,
    causalRelations,
    trajectory,
    reviewCueCount: reviewCueSignals.length,
  };
}
