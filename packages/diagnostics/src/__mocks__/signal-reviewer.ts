import type { ReviewInput } from '../review/review-request.js';
import type { ReviewOutput } from '../review/review-response.js';
import type { SignalReviewer, SignalVerdict } from '../review/schema.js';
import { closedEvidence, SUPPORTED_CASE_ASSESSMENT } from '../__fixtures__/evidence-assessment.js';

export type MockReviewMode = 'confirm-all' | 'reject-all' | 'abstain-all' | 'reclassify-all';

/**
 * Dependency-free {@link SignalReviewer} mock for package tests. It applies a
 * fixed disposition to every signal, citing the full fact pool of the bundle.
 * The proposal itself is compiled later by the admission gate.
 *
 * `reclassify-all` exercises the reclassification path end to end: for each
 * signal it picks the first member of that signal's `allowedCategoryKeys` as the
 * target category, falling back to `inconclusive` when the policy permits no
 * reclassification.
 */
export function createMockSignalReviewer(opts: { mode: MockReviewMode }): SignalReviewer {
  return {
    async evaluate(input: ReviewInput): Promise<ReviewOutput> {
      const bundle = input.bundle;
      const supportingFactIdsFor = (signalId: string) =>
        bundle.signalEvidenceLinks
          .filter((link) => link.signalId === signalId)
          .map((link) => link.factId);
      const verdicts: SignalVerdict[] = bundle.signals.map((signal) => {
        const supportingFactIds = supportingFactIdsFor(signal.signalId);
        if (opts.mode === 'reclassify-all') {
          const allowed = signal.reviewPolicy.allowedReclassifyTo;
          const target = allowed[0];
          if (!target) {
            // No reclassification target for this observationType: fail closed
            // rather than invent a category.
            return {
              signalId: signal.signalId,
              disposition: 'inconclusive' as const,
              supportingFactIds: [],
              contradictingFactIds: [],
              causalRole: 'independent' as const,
              parentSignalId: null,
              findingStatement: '',
              caseAssessment: 'insufficient_information' as const,
              evidence: closedEvidence(),
            };
          }
          return {
            signalId: signal.signalId,
            disposition: 'reclassified' as const,
            categoryKey: target,
            supportingFactIds,
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: 'The cited facts establish the observed diagnostic issue.',
            caseAssessment: SUPPORTED_CASE_ASSESSMENT,
            evidence: closedEvidence(),
          };
        }
        const disposition =
          opts.mode === 'confirm-all'
            ? ('confirmed' as const)
            : opts.mode === 'reject-all'
              ? ('dismissed' as const)
              : ('inconclusive' as const);
        return {
          signalId: signal.signalId,
          disposition,
          supportingFactIds: disposition === 'confirmed' ? supportingFactIds : [],
          contradictingFactIds: [],
          causalRole: 'independent' as const,
          parentSignalId: null,
          findingStatement:
            disposition === 'confirmed'
              ? 'The cited facts establish the observed diagnostic issue.'
              : '',
          caseAssessment:
            disposition === 'confirmed'
              ? SUPPORTED_CASE_ASSESSMENT
              : ('insufficient_information' as const),
          evidence: closedEvidence(),
        };
      });
      return { verdicts, discoveries: [], reviewerRefs: ['mock'], metadata: { mode: opts.mode } };
    },
  };
}
