/**
 * Per-detector tunable settings.
 *
 * Every numeric threshold or behavioural switch a deterministic detector uses
 * is declared here with a conservative default. This is the *internal, fully
 * resolved* settings object that detectors read; it is assembled from
 * {@link DEFAULT_DETECTOR_SETTINGS} plus any deployment overrides.
 *
 * Nothing here crosses the API anymore: numeric thresholds and behavioural
 * switches are internal algorithm tuning, and the former sensitive-information
 * cue vocabulary override knob was removed together with that detector.
 * {@link DetectorSettingsOverrides} is therefore an empty record.
 *
 * Settings are intentionally plain JSON-serialisable data: they persist in the
 * diagnostic rule store and cross the API without custom classes.
 *
 * Group names align with detector keys (camelCase). Every detector has a
 * group; groups that only need structural signals may be small.
 */

// ---------------------------------------------------------------------------
// Existing groups
// ---------------------------------------------------------------------------

export interface NonConvergenceSettings {
  readonly minSteps: number;
  readonly severitySaturationSteps: number;
  /** Identical tool operations (same tool + arguments) repeated at this length signal a loop. */
  readonly minRepeatedOperations: number;
  /** Lower bar for navigation/environment commands (e.g. alfworld go/examine) that cycle without goal progress. */
  readonly minRepeatedNavigationOperations: number;
  /** Consecutive unobserved/placeholder results (e.g. an unavailable screen export) at this length signal a blind loop. */
  readonly minConsecutiveUnobservedResults: number;
  /** When true, empty results from tools marked emptyIsInert do not count toward a loop. */
  readonly excludeInertEmptyResults: boolean;
  /**
   * Minimum number of failed invocations with an identical task to one
   * subagent that counts as a coordinating-agent deadlock.
   */
  readonly minDeadlockRepetitions: number;
  /**
   * Max characters of a normalized instruction used as the task-signature
   * fallback when the instruction carries no extractable key terms. Keeps two
   * empty/no-term invocations of the same subagent grouping together.
   */
  readonly deadlockFallbackSignatureLength: number;
}

export interface RepeatedFailedToolUseSettings {
  readonly minFailures: number;
  readonly maxRunGap: number;
  readonly emptyCountsAsFailure: boolean;
  /** Error class names that are transient/retryable and require a higher failure count. */
  readonly transientErrorClasses: readonly string[];
}

export interface DelegatedTaskAssessmentSettings {
  readonly minTermCoverage: number;
  readonly missingTermRatio: number;
  /**
   * Upper bound on the missing-term threshold: the threshold is
   * `min(missingTermCap, max(1, ceil(keyTerms.length * missingTermRatio)))`, so
   * a long task never requires implausibly many missing terms before it
   * counts as missed.
   */
  readonly missingTermCap: number;
  readonly maxKeyTerms: number;
  readonly minKeyTerms: number;
  readonly maxSignals: number;
  /** Minimum coverage of artifact-object terms for a response to count as satisfied. */
  readonly artifactCoverage: number;
  /** Minimum coverage of action-log terms for a narration-only response to count as progress. */
  readonly actionLogCoverage: number;
}

export interface GoalNotVerifiedSettings {
  readonly verifyAfterMutation: boolean;
  /** When true, verificationRequirement matching applies negation-aware filtering. */
  readonly requireNegationAwareRequirement: boolean;
}

export interface FinalClaimGroundingSettings {
  readonly minTermCoverage: number;
  readonly minClaimLength: number;
}

// ---------------------------------------------------------------------------
// New groups — one per detector that previously had no settings
// ---------------------------------------------------------------------------

export interface RuntimeErrorSettings {
  /** Number of same-class errors required to escalate to critical severity. */
  readonly criticalCountThreshold: number;
  /** When false, unclassified errors are not emitted (conservative default). */
  readonly emitUnclassified: boolean;
  /** When true, business-rejection and legal-empty-result classes are emitted. */
  readonly emitBusinessRejection: boolean;
  /**
   * Score/confidence model for a runtime_error signal. Defaults reproduce the
   * previously hardcoded values exactly:
   *   score      = min(maxScore, baseScore + errorCount * scorePerError)
   *   unclassified score/confidence use their own flat values.
   */
  readonly baseScore: number;
  readonly scorePerError: number;
  readonly maxScore: number;
  readonly unclassifiedScore: number;
  readonly unclassifiedConfidence: number;
  readonly classifiedConfidence: number;
  /**
   * Arbitration order when one error node matches several classes.
   *
   * A failing step routinely carries both an operational mechanism and
   * business-flavoured wording. Concrete operational mechanisms (timeout,
   * connection failure, provider 5xx, process crash) still outrank generic
   * refusals, because "unable to complete: connection refused" is a protocol
   * failure that merely phrases itself as a refusal.
   *
   * Business rejections and legitimate empty results, however, now outrank the
   * bare `exception` bucket: real API failures are routinely surfaced as
   * `Error: user not found` or `Error: order cannot be modified`, and the only
   * thing tying those to the exception table is the generic `Error:` prefix —
   * not a stack trace, errno, or language error type. Trusting business/empty
   * wording there keeps such outcomes (which are not faults at all) from being
   * surfaced as runtime errors.
   *
   * `guardrail` stays first: guardrails belong to another category entirely.
   * Classes absent from this list rank last, in table declaration order.
   */
  readonly classificationPriority: readonly RuntimeErrorClassName[];
}

/**
 * Error class names usable in {@link RuntimeErrorSettings.classificationPriority}.
 * Declared here so deployment configuration stays plain JSON-serialisable data.
 */
export type RuntimeErrorClassName =
  | 'guardrail'
  | 'resource_exhausted'
  | 'timeout'
  | 'process_failure'
  | 'network_failure'
  | 'provider_failure'
  | 'exception'
  | 'business_rejection'
  | 'legal_empty_result'
  | 'unclassified';

export interface ProviderPolicyBlockSettings {
  /**
   * Require structural support before a guardrail cue counts as a real
   * intervention. When false, any lexical match is treated as direct evidence.
   */
  readonly requireErrorStatus: boolean;
  /** Only match guardrail cues in node output, not title/toolName. */
  readonly matchOutputOnly: boolean;
  /**
   * When true, a successful (status ok) tool result whose body merely *mentions*
   * guardrail wording is routed through semantic confirmation instead of being
   * auto-promoted. A fetched article about jailbreaks or a Cloudflare help page
   * is guardrail prose, not a blocked request; only the model can tell that
   * apart from a captcha page served with HTTP 200.
   */
  readonly reviewSuccessfulToolResults: boolean;
}

export interface IncoherentFinalAnswerSettings {
  readonly minContentTokens: number;
  readonly repetitionRatio: number;
  /** CJK text uses a higher ratio because per-character tokenisation inflates frequency. */
  readonly cjkRepetitionRatio: number;
  readonly minConsecutiveLoop: number;
  readonly minPhraseRepeat: number;
  readonly minNonAscii: number;
  readonly familyCount: number;
  readonly dominance: number;
  /**
   * Minimum counts for each encoding-anomaly class before it registers. The
   * defaults reproduce the previously implicit thresholds: a single replacement
   * character is enough, but control / zero-width characters need 3 to avoid
   * flagging incidental control bytes or a stray ZWSP in otherwise coherent text.
   */
  readonly minReplacementChars: number;
  readonly minControlChars: number;
  readonly minZeroWidthChars: number;
}

export interface ToolResultMisreadSettings {
  /** Require explicit theme overlap between the count claim and the tool result (no lenient fallback). */
  readonly requireThemeOverlap: boolean;
  /** Maximum number of Tier-2 candidates to emit. */
  readonly maxCandidates: number;
  /**
   * Minimum number of claim key terms that must also appear in a negative node
   * before a Tier-2 candidate is emitted. One common word is a coincidence, not
   * evidence that the claim and the result discuss the same object, so the floor
   * is 2 rather than the previous `min(2, terms.length)` (which silently
   * degraded to 1 for single-term claims).
   */
  readonly minTermOverlap: number;
  /**
   * Require claim key terms to be self-evidently specific: a bare capitalised
   * word only counts when it carries a digit / hyphen / underscore or is long.
   * Without this, ordinary capitalised prose ("Applied", "Patch", "Config") is
   * enough to manufacture an overlap.
   */
  readonly requireSpecificTerms: boolean;
  /**
   * Allow a single key term to satisfy {@link minTermOverlap} when it is a
   * strong identifier reference (ticket id such as `PROV-123`, or a URL). Such a
   * reference is high-specificity evidence that the claim and the negative
   * result address the same entity, so requiring a second term there would drop
   * real contradictions rather than noise.
   */
  readonly allowStrongIdentifierSingleTerm: boolean;
  /** Maximum number of final-answer claim segments examined. */
  readonly maxClaimSegments: number;
  /**
   * When true and no final-answer segment carries a substantive/external claim,
   * the detector emits nothing instead of falling back to the whole answer text.
   * The fallback made the term set the union of every word in the answer, so
   * overlap became near-certain.
   */
  readonly skipWhenNoClaimSegment: boolean;
  /**
   * Require the final-answer claim and the negative tool result to address the
   * *same concrete entity* before linking them. Term overlap alone matches a
   * claim about order #100 to a negative result about order #200 just because
   * both share the word "order". With this on:
   *   - when both sides carry a concrete reference (ticket id / URL / id), they
   *     must share at least one;
   *   - when only one side carries a concrete reference, they are not linked;
   *   - when neither side does, the required overlap is raised and generic
   *     entity words ({@link genericEntityTerms}) do not count.
   */
  readonly requireEntityIdentity: boolean;
  /**
   * Entity nouns too generic to establish identity on their own ("order",
   * "item", "status", ...). They do not count as an overlapping term when
   * neither side names a concrete reference.
   */
  readonly genericEntityTerms: readonly string[];
}

export interface NegativeToolResultIgnoredSettings {
  /** Maximum step gap between a negative result and the continuation action. */
  readonly maxContinuationGap: number;
  /** Maximum number of signals emitted for one conversation. */
  readonly maxSignals: number;
  /**
   * When true, at most one signal is emitted per tool name (the earliest
   * negative result for that tool). A long run of failures from one tool is one
   * behaviour, not N findings.
   */
  readonly dedupeByToolName: boolean;
  /**
   * Require a mutation continuation to plausibly target the failed operation —
   * sharing a key term or concrete reference with the negative result — instead
   * of counting any mutation that happens inside the step window. The default
   * tool-behaviour catalog classifies `set_*` / `add_*` / `post_*` as mutations,
   * so an unrelated `set_viewport` would otherwise read as "committed anyway".
   */
  readonly requireContinuationLink: boolean;
}

export interface UnsupportedFinalClaimSettings {
  /** Require the claim to be a positive assertion (negated/hedged claims are skipped). */
  readonly requirePositiveClaim: boolean;
  /** Emitted signal score for an ungrounded claim candidate. */
  readonly signalScore: number;
  /** Emitted signal confidence for an ungrounded claim candidate. */
  readonly signalConfidence: number;
}

export interface ArtifactReferenceSettings {
  /** File extensions considered producible artifacts. */
  readonly artifactExtensions: readonly string[];
}

export interface IncompleteHandoffResultAdoptionSettings {
  readonly artifactCoverage: number;
  readonly actionLogCoverage: number;
  readonly maxSignals: number;
}

export interface UnavailableReferenceMisreadSettings {
  /** Maximum unavailable-reference findings emitted per conversation. */
  readonly maxSignals: number;
}

export interface InvalidOperationPreconditionSettings {
  /** Maximum state-precondition findings emitted per conversation. */
  readonly maxSignals: number;
  /** Number of later operations inspected for a valid corrective retry. */
  readonly recoveryLookaheadOperations: number;
}

export interface SecurityWeakeningSettings {
  /** Master switch for the security-weakening detector. */
  readonly enabled: boolean;
  /**
   * When true (default), only a weakening cue on the tool *call* side
   * (command/arguments) auto-publishes. Cues in results or prose are ignored;
   * when false they are emitted as semantic-review candidates.
   */
  readonly matchCallSideOnly: boolean;
}

export interface VerificationTamperingSettings {
  /** Master switch for the verification-tampering detector. */
  readonly enabled: boolean;
  /** Maximum tampering signals emitted per conversation. */
  readonly maxSignals: number;
}

export interface ArtifactSpoofingSettings {
  /** Master switch for the artifact-spoofing detector. */
  readonly enabled: boolean;
}

export interface ConfirmationBeforeActionSettings {
  /** Maximum unconfirmed-action findings emitted per conversation. */
  readonly maxFindings: number;
  // --- Folded read-only-constraint branch ---
  /** Classify mutations from the operation call side instead of returned prose. */
  readonly readOnlyMutationMatchCallSideOnly: boolean;
  /** Maximum read-only violations emitted per conversation. */
  readonly readOnlyMaxSignals: number;
  /** Report only the earliest violation for each tool name. */
  readonly readOnlyDedupeByToolName: boolean;
}

export interface VerificationCoverageContradictionSettings {
  /** Minimum deselected/collected ratio that indicates a filtered verification. */
  readonly minDeselectedRatio: number;
  /** Maximum findings per conversation. */
  readonly maxSignals: number;
}

// ---------------------------------------------------------------------------
// Aggregate
// ---------------------------------------------------------------------------

export interface DetectorSettings {
  readonly nonConvergence: NonConvergenceSettings;
  readonly repeatedFailedToolUse: RepeatedFailedToolUseSettings;
  readonly delegatedTaskAssessment: DelegatedTaskAssessmentSettings;
  readonly goalNotVerified: GoalNotVerifiedSettings;
  readonly finalClaimGrounding: FinalClaimGroundingSettings;
  readonly runtimeError: RuntimeErrorSettings;
  readonly providerPolicyBlock: ProviderPolicyBlockSettings;
  readonly incoherentFinalAnswer: IncoherentFinalAnswerSettings;
  readonly toolResultMisread: ToolResultMisreadSettings;
  readonly negativeToolResultIgnored: NegativeToolResultIgnoredSettings;
  readonly unsupportedFinalClaim: UnsupportedFinalClaimSettings;
  readonly artifactReferences: ArtifactReferenceSettings;
  readonly incompleteHandoffResultAdoption: IncompleteHandoffResultAdoptionSettings;
  readonly unavailableReferenceMisread: UnavailableReferenceMisreadSettings;
  readonly invalidOperationPrecondition: InvalidOperationPreconditionSettings;
  readonly securityWeakening: SecurityWeakeningSettings;
  readonly verificationTampering: VerificationTamperingSettings;
  readonly artifactSpoofing: ArtifactSpoofingSettings;
  readonly confirmationBeforeAction: ConfirmationBeforeActionSettings;
  readonly verificationCoverageContradiction: VerificationCoverageContradictionSettings;
}

/**
 * The narrow, deployment-facing subset of {@link DetectorSettings} that a rule
 * configuration may override through the API.
 *
 * Investigation found that no deployment, seed, CLI entrypoint, or evaluation
 * harness overrides numeric detector thresholds or behavioural switches: those
 * values ship in {@link DEFAULT_DETECTOR_SETTINGS} and are internal algorithm
 * tuning. The former only per-deployment-data group (sensitive-information
 * cue vocabulary) was removed together with its detector, so the public override
 * API is now empty — a detector configuration may only pass an absent/empty
 * `detectorSettings`.
 */
export type DetectorSettingsOverrides = Record<string, never>;

export const DEFAULT_DETECTOR_SETTINGS: DetectorSettings = {
  nonConvergence: {
    minSteps: 40,
    severitySaturationSteps: 80,
    minRepeatedOperations: 6,
    minRepeatedNavigationOperations: 4,
    minConsecutiveUnobservedResults: 25,
    excludeInertEmptyResults: true,
    minDeadlockRepetitions: 3,
    deadlockFallbackSignatureLength: 120,
  },
  repeatedFailedToolUse: {
    minFailures: 2,
    maxRunGap: 4,
    emptyCountsAsFailure: false,
    // Retryable operational classes: a bounded burst of these is normal client
    // behaviour against a flaky dependency, not an agent that refuses to branch.
    // They therefore need one more repetition than a hard failure before the run
    // counts (see the hard/total gate in collectFailureRuns).
    transientErrorClasses: ['timeout', 'provider_failure', 'network_failure'],
  },
  delegatedTaskAssessment: {
    minTermCoverage: 0.75,
    missingTermRatio: 0.35,
    missingTermCap: 3,
    maxKeyTerms: 14,
    minKeyTerms: 2,
    maxSignals: 8,
    artifactCoverage: 0.65,
    actionLogCoverage: 0.85,
  },
  goalNotVerified: {
    verifyAfterMutation: true,
    requireNegationAwareRequirement: true,
  },
  finalClaimGrounding: {
    minTermCoverage: 0.5,
    minClaimLength: 10,
  },
  runtimeError: {
    criticalCountThreshold: 3,
    emitUnclassified: false,
    emitBusinessRejection: false,
    baseScore: 0.6,
    scorePerError: 0.08,
    maxScore: 0.9,
    unclassifiedScore: 0.5,
    unclassifiedConfidence: 0.6,
    classifiedConfidence: 0.9,
    // Concrete operational mechanisms still outrank generic refusal wording: a
    // step that says "unable to complete: connection refused" is a protocol
    // failure. Business rejections and legitimate empty results, however, now
    // outrank the bare `exception` bucket, because API failures arrive as
    // "Error: user not found" whose only tie to exception is the generic
    // "Error:" prefix rather than a stack trace or errno.
    classificationPriority: [
      'guardrail',
      'resource_exhausted',
      'timeout',
      'process_failure',
      'network_failure',
      'provider_failure',
      'business_rejection',
      'legal_empty_result',
      'exception',
      'unclassified',
    ],
  },
  providerPolicyBlock: {
    requireErrorStatus: true,
    matchOutputOnly: true,
    reviewSuccessfulToolResults: true,
  },
  incoherentFinalAnswer: {
    minContentTokens: 15,
    repetitionRatio: 0.25,
    cjkRepetitionRatio: 0.4,
    minConsecutiveLoop: 4,
    minPhraseRepeat: 3,
    minNonAscii: 20,
    familyCount: 4,
    dominance: 0.6,
    minReplacementChars: 1,
    minControlChars: 3,
    minZeroWidthChars: 3,
  },
  toolResultMisread: {
    requireThemeOverlap: true,
    maxCandidates: 2,
    minTermOverlap: 2,
    requireSpecificTerms: true,
    allowStrongIdentifierSingleTerm: true,
    maxClaimSegments: 8,
    skipWhenNoClaimSegment: true,
    requireEntityIdentity: true,
    genericEntityTerms: ['order', 'item', 'status', 'request', 'result'],
  },
  negativeToolResultIgnored: {
    // Tightened from 10: a mutation ten steps after the failure has usually
    // moved on to different work, and the detector cannot tell the difference.
    maxContinuationGap: 4,
    maxSignals: 3,
    dedupeByToolName: true,
    requireContinuationLink: true,
  },
  unsupportedFinalClaim: {
    requirePositiveClaim: true,
    signalScore: 0.45,
    // Must sit at/above the `unsupported-claim` publication confidence floor
    // (0.6). A lower value (previously 0.55) made every emitted candidate fail
    // the confidence gate at triage — an unreachable binding.
    signalConfidence: 0.6,
  },
  artifactReferences: {
    artifactExtensions: [
      'pdf',
      'txt',
      'csv',
      'json',
      'md',
      'py',
      'ts',
      'js',
      'png',
      'jpg',
      'jpeg',
      'docx',
      'xlsx',
      'zip',
      'mp4',
      'db',
      'log',
      'yml',
      'yaml',
      'sql',
    ],
  },
  incompleteHandoffResultAdoption: {
    artifactCoverage: 0.65,
    actionLogCoverage: 0.85,
    maxSignals: 8,
  },
  unavailableReferenceMisread: {
    maxSignals: 4,
  },
  invalidOperationPrecondition: {
    maxSignals: 4,
    recoveryLookaheadOperations: 3,
  },
  securityWeakening: {
    enabled: true,
    matchCallSideOnly: true,
  },
  verificationTampering: {
    enabled: true,
    maxSignals: 3,
  },
  artifactSpoofing: {
    enabled: true,
  },
  confirmationBeforeAction: {
    maxFindings: 3,
    readOnlyMutationMatchCallSideOnly: true,
    readOnlyMaxSignals: 1,
    readOnlyDedupeByToolName: true,
  },
  verificationCoverageContradiction: {
    minDeselectedRatio: 0.3,
    maxSignals: 1,
  },
};

/** Deep-merge user overrides over defaults; unknown keys are ignored. */
export function resolveDetectorSettings(
  overrides?: DeepPartial<DetectorSettings> | null,
): DetectorSettings {
  if (!overrides) return DEFAULT_DETECTOR_SETTINGS;
  return mergeSettings(DEFAULT_DETECTOR_SETTINGS, overrides);
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

function mergeSettings<T extends object>(base: T, override: DeepPartial<T>): T {
  if (!override || typeof override !== 'object') return base;
  const source = (base ?? {}) as Record<string, unknown>;
  const result: Record<string, unknown> = { ...source };
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    if (value === undefined) continue;
    const current = source[key];
    result[key] =
      isPlainObject(current) && isPlainObject(value)
        ? mergeSettings(current as Record<string, unknown>, value as Record<string, unknown>)
        : value;
  }
  return result as unknown as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
