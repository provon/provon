import type { CheckStatus } from '../../packages/checks/src/signals/types.js';
import type {
  CheckProfile,
  CheckOutputKind,
} from '../../packages/checks/src/check/check-profile.ts';

/**
 * Eval-facing projection of what a check profile is allowed to compute and
 * emit. This is the eval runner's OWN view of the profile capabilities — it is
 * intentionally NOT part of the production checks package core: the core
 * pipeline only consults the boolean `reviewerRunsForProfile(profile)` gate
 * (does structured semantic review run?). The richer descriptor below
 * (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses) exists
 * only to describe a finished run to the ATD submission scorer and other
 * eval/run-metadata consumers.
 *
 * The production package deliberately does not export this record; the CLI's
 * public `check` JSON output retains its own compatibility descriptor (see
 * cli/src/checks) rather than importing this eval projection.
 */
export interface ChecksCapabilities {
  profile: CheckProfile;
  /** `signals` for the rule-only output; `check` for the reviewed pipeline. */
  outputKind: CheckOutputKind;
  /** Structured model review runs as the publication gate. */
  semanticReview: boolean;
  /** Causal graph / root-symptom adjudication runs over confirmed signals. */
  causalAdjudication: boolean;
  /** A single root cause is selected (review-declared, fails closed on ambiguity). */
  rootCauseSelection: boolean;
  /** Terminal statuses this profile can resolve a signal into. */
  emitsStatuses: readonly CheckStatus[];
}

const RULE_SIGNALS_CAPABILITIES: ChecksCapabilities = {
  profile: 'rule-signals',
  outputKind: 'signals',
  semanticReview: false,
  // rule-signals emits flat signals: it builds no causal graph, assigns no
  // root/symptom observation roles, selects no root cause, and runs no diversity
  // tiering. It keeps only the pure orphan-consequence publication suppression.
  // causalAdjudication and rootCauseSelection are therefore both off.
  causalAdjudication: false,
  rootCauseSelection: false,
  emitsStatuses: ['confirmed', 'lead', 'withheld'],
};

const REVIEWED_CHECK_CAPABILITIES: ChecksCapabilities = {
  profile: 'reviewed-check',
  outputKind: 'check',
  semanticReview: true,
  causalAdjudication: true,
  rootCauseSelection: true,
  emitsStatuses: ['confirmed', 'lead', 'rejected', 'withheld'],
};

/** The eval projection of a check profile's capability record. */
export function checkCapabilities(profile: CheckProfile): ChecksCapabilities {
  return profile === 'rule-signals' ? RULE_SIGNALS_CAPABILITIES : REVIEWED_CHECK_CAPABILITIES;
}
