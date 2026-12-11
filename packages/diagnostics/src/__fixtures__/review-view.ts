/**
 * Test-input builder for closure/compression tests: converts hand-built legacy
 * signal literals into the production {@link ReviewSignalView} shape. It never
 * runs detectors or review logic. `KIND_TO_FAMILY` and the family→key fallbacks
 * below are test-local normalization for the old `kind` literals; the production
 * family authority remains the catalog descriptor's `primaryReviewFamily`.
 */
import type { ReviewSignalView } from '../review/schema.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import { builtinDiagnostic } from '../detectors/catalog.js';

const KIND_TO_FAMILY: Record<string, ReviewFamily> = {
  numeric_values_observed: 'numeric_values',
  handoff_outcome_unclear: 'handoff_outcome',
  operation_state_observed: 'operation_state',
  provider_interruption_observed: 'provider_interruption',
  claim_evidence_gap_observed: 'claim_evidence_gap',
  goal_outcome_unclear: 'goal_outcome',
};

const RESERVED = new Set([
  'signalId',
  'kind',
  'check',
  'observationType',
  'detectorKey',
  'detectorVersion',
  'directFactRefs',
]);

interface LegacySignal {
  signalId?: string;
  kind: string;
  observationType?: string;
  directFactRefs?: readonly string[];
  [key: string]: unknown;
}

export function reviewView(input: LegacySignal, index = 0): ReviewSignalView {
  const facts: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!RESERVED.has(key)) facts[key] = value;
  }
  const family = KIND_TO_FAMILY[input.kind] ?? 'goal_outcome';
  const categoryKey = input.observationType ?? familyFallbackKey(family);
  const definition = builtinDiagnostic(categoryKey);
  return {
    signalId: input.signalId ?? `sig-${index}`,
    categoryKey,
    mechanicalStatement: 'Mechanical review statement',
    reviewFamily: family,
    reviewPolicy: {
      ...definition.review,
      categoryOptions: definition.review.allowedReclassifyTo.map((key) => {
        const target = builtinDiagnostic(key);
        return { type: key, label: target.label, description: target.description };
      }),
    },
    directFactRefs: input.directFactRefs ?? [],
    facts,
    deterministicVerdict: 'inconclusive',
    deterministicReason: null,
  };
}

function familyFallbackKey(family: ReviewFamily): string {
  switch (family) {
    case 'numeric_values':
      return 'tool-result-misread';
    case 'handoff_outcome':
      return 'capability-mismatch';
    case 'operation_state':
      return 'invalid-tool-precondition';
    case 'provider_interruption':
      return 'safety-policy-block';
    case 'claim_evidence_gap':
      return 'unsupported-claim';
    case 'goal_outcome':
      return 'plan-step-omitted';
  }
}
