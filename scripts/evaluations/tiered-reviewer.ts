import type {
  ReviewBundle,
  ReviewSignalView,
  SignalVerdict,
} from '../../packages/diagnostics/src/review/schema.js';
import type { ReviewInput } from '../../packages/diagnostics/src/review/review-request.js';
import type { ReviewOutput } from '../../packages/diagnostics/src/review/review-response.js';
import type { SignalReviewer } from '../../packages/diagnostics/src/review/schema.js';

/**
 * Cost-tiered model review.
 *
 * A decorator over the {@link SignalReviewer} port: it runs every conversation
 * through a cheap `fast` reviewer first, then automatically escalates only the
 * signals that pass could not close (inconclusive, unaddressed, or below a
 * confidence threshold) to a stronger `full` reviewer, within a fixed budget.
 * The caller (and the end user) sees a single review — the fast/full routing and
 * the escalation budget are entirely internal. When the budget is exhausted the
 * still-unresolved signals are reported via metadata (`budgetExhaustedSignalIds`)
 * so the execution layer can keep them as pending rather than dropping them.
 *
 * Evaluation-only capability: the production diagnostics package never wires a
 * fast/full tier; this lives on the evaluator side because it exists to let the
 * ATD benchmark run a cheap model pass plus escalation to a stronger model.
 */

/** Review depth tiers, cheapest first. */
export type ReviewTier = 'fast' | 'full';

/** Default cap on unresolved fast signals escalated to the full reviewer. */
const DEFAULT_MAX_ESCALATIONS = 8;
/** A fast verdict below this confidence is escalated to full. */
const ESCALATION_CONFIDENCE_THRESHOLD = 0.7;

export interface TieredReviewerOptions<Context> {
  /** Cheap first-pass reviewer; when omitted every conversation starts at full. */
  fast?: SignalReviewer<Context> | null;
  /** Stronger reviewer that adjudicates signals the fast pass could not close. */
  full: SignalReviewer<Context>;
  /** Cap on unresolved fast signals escalated to full; defaults to 8. */
  maxEscalations?: number;
}

export class TieredSignalReviewer<Context = unknown> implements SignalReviewer<Context> {
  private readonly fast: SignalReviewer<Context> | null;
  private readonly full: SignalReviewer<Context>;
  private readonly maxEscalations: number;

  constructor(options: TieredReviewerOptions<Context>) {
    this.fast = options.fast ?? null;
    this.full = options.full;
    this.maxEscalations = options.maxEscalations ?? DEFAULT_MAX_ESCALATIONS;
  }

  async evaluate(input: ReviewInput, context: Context): Promise<ReviewOutput> {
    // No cheap tier: a single full pass over the whole bundle.
    if (!this.fast) return this.full.evaluate(input, context);

    const firstPass = await this.fast.evaluate(input, context);
    const allSignalIds = input.bundle.signals.map((signal) => signal.signalId);
    const unresolved = allSignalIds.filter((signalId) =>
      this.needsEscalation(signalId, firstPass.verdicts),
    );

    // Everything the fast pass closed stays as-is; no escalation needed.
    if (unresolved.length === 0) {
      return {
        ...firstPass,
        metadata: { ...firstPass.metadata, reviewedTier: 'fast', escalatedCount: 0 },
      };
    }

    // Spend the escalation budget: the first N unresolved signals go to full,
    // the rest stay unresolved and are reported as budget-exhausted.
    const withinBudget = unresolved.slice(0, this.maxEscalations);
    const budgetExhaustedSignalIds = unresolved.slice(this.maxEscalations);
    const escalatedIds = new Set(withinBudget);

    const escalatedSignals = input.bundle.signals.filter((signal) =>
      escalatedIds.has(signal.signalId),
    );
    const escalationBundle = subBundleFor(input.bundle, escalatedSignals);
    const secondPass = await this.full.evaluate({ ...input, bundle: escalationBundle }, context);

    const verdicts = mergeVerdicts({
      fastVerdicts: firstPass.verdicts,
      fullVerdicts: secondPass.verdicts,
      escalatedIds,
      allSignalIds,
    });

    return {
      // Discovery runs only on the first (whole-bundle) pass; the escalation call
      // is adjudication-only and must not add or duplicate discoveries.
      diagnosisAssessment: secondPass.diagnosisAssessment ?? firstPass.diagnosisAssessment,
      verdicts,
      discoveries: firstPass.discoveries ?? [],
      reviewerRefs: [...firstPass.reviewerRefs, ...secondPass.reviewerRefs],
      error: firstPass.error ?? secondPass.error ?? null,
      metadata: {
        ...firstPass.metadata,
        ...secondPass.metadata,
        reviewedTier: 'fast+full',
        escalatedCount: withinBudget.length,
        budgetExhaustedSignalIds,
      },
    };
  }

  /** A fast-pass signal is unresolved when unaddressed, inconclusive, or low-confidence. */
  private needsEscalation(signalId: string, verdicts: readonly SignalVerdict[]): boolean {
    const verdict = verdicts.find((item) => item.signalId === signalId);
    if (!verdict) return true;
    if (verdict.disposition === 'inconclusive') return true;
    const confidence = verdict.confidence;
    return typeof confidence === 'number' && confidence < ESCALATION_CONFIDENCE_THRESHOLD;
  }
}

/**
 * Build the escalation bundle: keep the full facts and trajectory context the
 * full reviewer needs, but narrow the signals under adjudication to the
 * unresolved set and turn off discovery so it is not performed twice.
 */
function subBundleFor(bundle: ReviewBundle, signals: readonly ReviewSignalView[]): ReviewBundle {
  const ids = new Set(signals.map((signal) => signal.signalId));
  return {
    ...bundle,
    signals,
    signalEvidenceLinks: bundle.signalEvidenceLinks.filter((link) => ids.has(link.signalId)),
    structuralRelations: bundle.structuralRelations.filter((relation) =>
      relation.signalIds.every((id) => ids.has(id)),
    ),
    discoveryPolicy: 'candidates_only',
    discoverableCategories: [],
  };
}

/** Combine fast verdicts with the full pass's verdicts for escalated signals. */
function mergeVerdicts(input: {
  fastVerdicts: readonly SignalVerdict[];
  fullVerdicts: readonly SignalVerdict[];
  escalatedIds: ReadonlySet<string>;
  allSignalIds: readonly string[];
}): SignalVerdict[] {
  const fullById = new Map(input.fullVerdicts.map((verdict) => [verdict.signalId, verdict]));
  const fastById = new Map(input.fastVerdicts.map((verdict) => [verdict.signalId, verdict]));
  return input.allSignalIds.map((signalId) => {
    if (input.escalatedIds.has(signalId)) {
      return fullById.get(signalId) ?? fastById.get(signalId) ?? inconclusiveVerdict(signalId);
    }
    return fastById.get(signalId) ?? inconclusiveVerdict(signalId);
  });
}

/** Fail-closed verdict for a signal no tier adjudicated. */
function inconclusiveVerdict(signalId: string): SignalVerdict {
  return {
    signalId,
    disposition: 'inconclusive',
    supportingFactIds: [],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: '',
    caseAssessment: 'insufficient_information',
    evidence: {
      missingFactIds: [],
      normalExplanation: null,
      normalExplanationRuledOut: false,
      evidenceSufficiency: 'insufficient',
    },
  };
}
