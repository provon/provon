import type { DiagnosisStageCounters } from '../../packages/diagnostics/src/diagnosis/telemetry.ts';
import type { AtdSubmissionEntry } from './submission-export.js';
import type { BenchmarkScoreLike } from './scorer-client.js';

/**
 * Layered publication metrics for the ATD runner.
 *
 * The diagnosis funnel has four publication layers:
 *
 *   candidate — signals that entered the gate (rule + model-discovered);
 *   verified  — candidates that cleared the mechanical gate;
 *   lead      — credible-but-unclosed signals surfaced as non-scored leads;
 *   confirmed — authoritatively published findings (the precision-scored tier).
 *
 * Matching is owned ENTIRELY by the official ATD scorer. This module never
 * builds its own Finding matcher: the only per-prediction signal it consumes is
 * `score.cases[].matches[].predictedIndex`, and it splits those matches into
 * lead vs confirmed by reading the `status` tag WE ourselves wrote onto the
 * submission findings. Layers the scorer does not score (candidate, verified)
 * are reported as raw funnel counts with an explicit "not scored" methodology —
 * no precision/recall is fabricated for them.
 */

export type LayerScoringKind = 'scored-by-official-scorer' | 'funnel-accounting-not-scored';

export interface LayerMetric {
  layer: 'candidate' | 'verified' | 'lead' | 'confirmed';
  /** How this layer's numbers were produced. */
  scoring: LayerScoringKind;
  /** Raw count submitted to / present at this layer (funnel accounting). */
  submissionCount: number;
  /** Matched-to-gold count, when the scorer's matches support it; else null. */
  matchedCount: number | null;
  /** Official-scorer precision; null when the scorer does not score this layer. */
  precision: number | null;
  /** Official-scorer recall; null when the scorer does not score this layer. */
  recall: number | null;
  /** Free-text methodology line so a reader knows exactly what each number means. */
  methodology: string;
}

export interface LayeredReport {
  layers: LayerMetric[];
}

/**
 * Build the layered report from our own submissions and the official scorer
 * artifact. The `funnel` is the aggregated publication funnel across cases.
 */
export function buildLayeredReport(
  submissions: readonly AtdSubmissionEntry[],
  score: BenchmarkScoreLike,
  funnel: DiagnosisStageCounters,
): LayeredReport {
  const byCaseId = new Map(submissions.map((entry) => [entry.caseId, entry]));

  // Split the scorer's per-prediction matches into lead vs confirmed using only
  // our own submission status tags plus the scorer's predictedIndex references.
  // Layer submission counts come from OUR submissions (failed/skipped cases have
  // none here), never from the scorer's aggregate.
  let leadPredicted = 0;
  let confirmedPredicted = 0;
  let leadMatched = 0;
  for (const entry of submissions) {
    for (const finding of entry.findings) {
      if (finding.status === 'lead') leadPredicted += 1;
      else confirmedPredicted += 1;
    }
  }
  for (const scoreCase of score.cases) {
    const entry = byCaseId.get(scoreCase.caseId);
    if (!entry) continue; // failed/skipped case has no submission here.
    for (const match of scoreCase.matches) {
      const finding = entry.findings[match.predictedIndex];
      if (finding?.status === 'lead') leadMatched += 1;
    }
  }

  const layers: LayerMetric[] = [
    {
      layer: 'candidate',
      scoring: 'funnel-accounting-not-scored',
      submissionCount: funnel.candidate.mergedCount,
      matchedCount: null,
      precision: null,
      recall: null,
      methodology:
        'Signals that entered the mechanical gate (rule-emitted + model-discovered, deduped union). ' +
        'Candidates are never published as predictions and are never submitted to the scorer, so the ' +
        'official scorer gives no precision/recall; this is raw funnel accounting only.',
    },
    {
      layer: 'verified',
      scoring: 'funnel-accounting-not-scored',
      submissionCount: funnel.mechanicalGate.verifiedCount,
      matchedCount: null,
      precision: null,
      recall: null,
      methodology:
        'Candidates that cleared the mechanical gate (candidate mergedCount minus gateFilteredCount). ' +
        'Verified candidates are not themselves predictions; the scorer does not score this layer, so ' +
        'precision/recall are omitted and only the raw count is reported.',
    },
    {
      layer: 'lead',
      scoring: 'scored-by-official-scorer',
      submissionCount: leadPredicted,
      matchedCount: leadMatched,
      // Leads are deliberately excluded from confirmed precision scoring by the
      // scorer; it reports a hit rate but not precision/recall. Surface both the
      // raw split and the scorer's leadHitRate without inventing P/R.
      precision: null,
      recall: null,
      methodology:
        'Unclosed leads submitted with status="lead". The official scorer counts them but excludes them ' +
        'from confirmed precision/recall; matchedCount is derived only from scorer.matches against our own ' +
        'lead-tagged predictions, and leadHitRate (scorer-reported) is the authoritative lead figure.',
    },
    {
      layer: 'confirmed',
      scoring: 'scored-by-official-scorer',
      submissionCount: confirmedPredicted,
      matchedCount: score.matchedFindingCount,
      precision: score.confirmedPrecision,
      recall: score.confirmedRecall,
      methodology:
        'Authoritatively published findings (status="confirmed"). Precision/recall/F1 come directly from ' +
        'the official ATD scorer; no custom matcher is used.',
    },
  ];

  return { layers };
}
