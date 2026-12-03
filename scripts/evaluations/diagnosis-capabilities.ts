import type { DiagnosisStatus } from '../../packages/diagnostics/src/signals/types.js';
import type {
  DiagnosisProfile,
  DiagnosisOutputKind,
} from '../../packages/diagnostics/src/diagnosis/diagnosis-profile.ts';

/**
 * Eval-facing projection of what a diagnosis profile is allowed to compute and
 * emit. This is the eval runner's OWN view of the profile capabilities — it is
 * intentionally NOT part of the production diagnostics package core: the core
 * pipeline only consults the boolean `reviewerRunsForProfile(profile)` gate
 * (does structured semantic review run?). The richer descriptor below
 * (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses) exists
 * only to describe a finished run to the ATD submission scorer and other
 * eval/run-metadata consumers.
 *
 * The production package deliberately does not export this record; the CLI's
 * public `diagnose` JSON output retains its own compatibility descriptor (see
 * cli/src/diagnostics) rather than importing this eval projection.
 */
export interface DiagnosticsCapabilities {
  profile: DiagnosisProfile;
  /** `signals` for the rule-only output; `diagnosis` for the reviewed pipeline. */
  outputKind: DiagnosisOutputKind;
  /** Structured model review runs as the publication gate. */
  semanticReview: boolean;
  /** Causal graph / root-symptom adjudication runs over confirmed signals. */
  causalAdjudication: boolean;
  /** A single root cause is selected (review-declared, fails closed on ambiguity). */
  rootCauseSelection: boolean;
  /** Terminal statuses this profile can resolve a signal into. */
  emitsStatuses: readonly DiagnosisStatus[];
}

const RULE_SIGNALS_CAPABILITIES: DiagnosticsCapabilities = {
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

const REVIEWED_DIAGNOSIS_CAPABILITIES: DiagnosticsCapabilities = {
  profile: 'reviewed-diagnosis',
  outputKind: 'diagnosis',
  semanticReview: true,
  causalAdjudication: true,
  rootCauseSelection: true,
  emitsStatuses: ['confirmed', 'lead', 'rejected', 'withheld'],
};

/** The eval projection of a diagnosis profile's capability record. */
export function diagnosisCapabilities(profile: DiagnosisProfile): DiagnosticsCapabilities {
  return profile === 'rule-signals' ? RULE_SIGNALS_CAPABILITIES : REVIEWED_DIAGNOSIS_CAPABILITIES;
}
