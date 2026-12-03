import type { CaseAssessment, ProposalEvidenceAssessment } from '../review/schema.js';

/**
 * The case-level assessment a publishable proposal must carry. Every mock that
 * expects a verdict/discovery to PUBLISH pairs this with {@link closedEvidence}.
 */
export const SUPPORTED_CASE_ASSESSMENT: CaseAssessment = 'supported_issue_present';

/**
 * Test helpers for the v3 per-proposal evidence assessment mode.
 *
 * {@link closedEvidence} simulates a model that fully adjudicated a publishable
 * candidate: no required evidence is missing, the strongest normal explanation
 * was checked and ruled out, and the direct evidence is sufficient. Use it on
 * every verdict/discoveries a test expects to PUBLISH (with
 * {@link SUPPORTED_CASE_ASSESSMENT}).
 *
 * {@link openEvidence} is the fail-closed default (what the parser produces for
 * a legacy v2 response): it must NOT publish.
 */
export function closedEvidence(
  overrides: Partial<ProposalEvidenceAssessment> = {},
): ProposalEvidenceAssessment {
  return {
    missingFactIds: [],
    normalExplanation: null,
    normalExplanationRuledOut: true,
    evidenceSufficiency: 'sufficient',
    ...overrides,
  };
}

export function openEvidence(): ProposalEvidenceAssessment {
  return {
    missingFactIds: [],
    normalExplanation: null,
    normalExplanationRuledOut: false,
    evidenceSufficiency: 'insufficient',
  };
}
