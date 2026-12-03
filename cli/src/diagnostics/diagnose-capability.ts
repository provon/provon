import type {
  DiagnosisProfile,
  DiagnosisOutputKind,
} from '@provon/diagnostics/conversation-diagnosis';
import type { DiagnosisStatus } from '@provon/diagnostics/signals/types';

/**
 * Compatibility descriptor surfaced verbatim by the public `provon diagnose` JSON
 * output. The production diagnostics package core no longer carries this richer
 * run-metadata record — it consults only the boolean `reviewerRunsForProfile`
 * gate. This descriptor is the CLI's own public-output contract and is intentionally
 * duplicated as a small, frozen table here rather than re-imported from an eval
 * projection.
 *
 * Call evidence (why this stays on the CLI):
 *   - cli/src/commands/diagnose.ts:154 writes `capability: result.capability` into
 *     the success JSON.
 *   - cli/src/commands/diagnose.test.ts:30-55 asserts rule-signals output
 *     `{ outputKind: 'signals', semanticReview: false, causalAdjudication: true,
 *     rootCauseSelection: false }`; :96-110 asserts reviewed-diagnosis output
 *     `{ outputKind: 'diagnosis', semanticReview: true }`.
 */
export interface DiagnosticsCapabilities {
  profile: DiagnosisProfile;
  outputKind: DiagnosisOutputKind;
  semanticReview: boolean;
  causalAdjudication: boolean;
  rootCauseSelection: boolean;
  emitsStatuses: readonly DiagnosisStatus[];
}

const RULE_SIGNALS_CAPABILITIES: DiagnosticsCapabilities = {
  profile: 'rule-signals',
  outputKind: 'signals',
  semanticReview: false,
  causalAdjudication: true,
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

/** The CLI public-output capability descriptor for a diagnosis profile. */
export function diagnoseCapabilities(profile: DiagnosisProfile): DiagnosticsCapabilities {
  return profile === 'rule-signals' ? RULE_SIGNALS_CAPABILITIES : REVIEWED_DIAGNOSIS_CAPABILITIES;
}
