import type { CheckProfile, CheckOutputKind } from '@provon/checks/conversation-check';
import type { CheckStatus } from '@provon/checks/signals/types';

/**
 * Compatibility descriptor surfaced verbatim by the public `provon check` JSON
 * output. The production checks package core no longer carries this richer
 * run-metadata record — it consults only the boolean `reviewerRunsForProfile`
 * gate. This descriptor is the CLI's own public-output contract and is intentionally
 * duplicated as a small, frozen table here rather than re-imported from an eval
 * projection.
 *
 * Call evidence (why this stays on the CLI):
 *   - cli/src/commands/check.ts:154 writes `capability: result.capability` into
 *     the success JSON.
 *   - cli/src/commands/check.test.ts:30-55 asserts rule-signals output
 *     `{ outputKind: 'signals', semanticReview: false, causalAdjudication: true,
 *     rootCauseSelection: false }`; :96-110 asserts reviewed-check output
 *     `{ outputKind: 'check', semanticReview: true }`.
 */
export interface ChecksCapabilities {
  profile: CheckProfile;
  outputKind: CheckOutputKind;
  semanticReview: boolean;
  causalAdjudication: boolean;
  rootCauseSelection: boolean;
  emitsStatuses: readonly CheckStatus[];
}

const RULE_SIGNALS_CAPABILITIES: ChecksCapabilities = {
  profile: 'rule-signals',
  outputKind: 'signals',
  semanticReview: false,
  causalAdjudication: true,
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

/** The CLI public-output capability descriptor for a check profile. */
export function checkCapabilities(profile: CheckProfile): ChecksCapabilities {
  return profile === 'rule-signals' ? RULE_SIGNALS_CAPABILITIES : REVIEWED_CHECK_CAPABILITIES;
}
