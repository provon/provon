import { dedupeEvidenceRefs } from '../trajectory/projection.js';
import {
  evidenceRefStableKey,
  findEventByEventId,
  findEventBySequence,
} from '../trajectory/evidence-references.js';
import { refsForFactId } from '../review/fact-references.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import { MODEL_REVIEW_REASON_PREFIX } from '../signals/types.js';
import type {
  EvaluatedSignal,
  SignalRejectionReason,
  SignalWithholdReason,
} from '../signals/types.js';
import type {
  EvidenceFact,
  FindingDraft,
  ReviewAdmission,
  SignalVerdict,
} from '../review/schema.js';
import { confirmed, rejected, withheld } from './signal-decision.js';

export function applyReviewVerdicts(input: {
  verdicts: readonly SignalVerdict[];
  admissions: readonly ReviewAdmission[];
  candidates: readonly EvaluatedSignal[];
  facts: readonly EvidenceFact[];
  trajectory: DiagnosticTrajectory;
  mechanicalHintIds: ReadonlySet<string>;
}): number {
  const bySignal = new Map(input.candidates.map((item) => [item.signal.id, item]));

  input.verdicts.forEach((verdict, index) => {
    const assessment = bySignal.get(verdict.signalId);
    if (!assessment) return;
    const admission = input.admissions[index]!;

    if (admission.admitted && admission.draft && verdict.causalRole !== 'duplicate') {
      applyFindingDraft(assessment.signal, admission.draft, verdict, input.facts, input.trajectory);
      assessment.decision = confirmed('review');
      assessment.pendingReview = false;
      assessment.signal.causality =
        verdict.causalRole === 'consequence' && verdict.parentSignalId
          ? { kind: 'consequence', causedBy: [verdict.parentSignalId] }
          : { kind: 'independent', causedBy: [] };
      return;
    }

    // Dismissed / duplicate are explicit rejections; any other non-admitted
    // outcome is a withhold (the reviewer could not close it).
    const rejectionReason: SignalRejectionReason | null =
      verdict.disposition === 'dismissed'
        ? 'model_review_dismissed'
        : verdict.causalRole === 'duplicate'
          ? 'model_review_duplicate'
          : null;
    const reason: SignalWithholdReason | null = rejectionReason
      ? null
      : 'model_review_inconclusive';
    assessment.pendingReview = false;
    assessment.decision = rejectionReason
      ? rejected(rejectionReason, rejectionHandoff(assessment))
      : withheld(reason!);
    assessment.signal.metadata = {
      ...assessment.signal.metadata,
      review: {
        disposition: verdict.disposition,
        causalRole: verdict.causalRole,
        parentSignalId: verdict.parentSignalId,
        admissionReason: admission.reason,
        ...(typeof verdict.confidence === 'number' ? { confidence: verdict.confidence } : {}),
      },
    };
  });

  for (const assessment of input.candidates) {
    if (assessment.pendingReview) {
      assessment.decision = withheld('model_review_inconclusive');
      assessment.pendingReview = false;
    }
  }
  return input.candidates.filter(
    (assessment) =>
      assessment.decision.status === 'withheld' &&
      assessment.decision.reason.startsWith(MODEL_REVIEW_REASON_PREFIX) &&
      !input.mechanicalHintIds.has(assessment.signal.id),
  ).length;
}

/**
 * Reuse the handoff the detector already built for this signal (evidence chain +
 * anchor + tool lifecycle), so a review rejection is self-contained without
 * re-deriving anything.
 */
function rejectionHandoff(assessment: EvaluatedSignal) {
  return assessment.signal.handoff;
}

function applyFindingDraft(
  signal: EvaluatedSignal['signal'],
  draft: FindingDraft,
  verdict: SignalVerdict,
  facts: readonly EvidenceFact[],
  trajectory: DiagnosticTrajectory,
): void {
  const evidenceRefs = dedupeEvidenceRefs([
    ...draft.evidenceFactIds.flatMap((factId) => refsForFactId(factId, facts, trajectory)),
    ...(draft.forcedEvidenceEventIds ?? []).flatMap((eventId) => {
      const node = findEventByEventId(trajectory, eventId);
      return node?.evidenceRefs ?? [];
    }),
    ...(draft.forcedEvidenceSequences ?? []).flatMap((sequence) => {
      const node = findEventBySequence(trajectory, sequence);
      return node?.evidenceRefs ?? [];
    }),
  ]);
  const statement = draft.statement.trim();
  const originalCategoryKey = signal.categoryKey;
  const reclassifiedCategoryKey =
    verdict.disposition === 'reclassified' ? draft.categoryKey : undefined;
  if (reclassifiedCategoryKey) {
    signal.categoryKey = reclassifiedCategoryKey;
    // Stable reclassify signature from the unified ref-key implementation —
    // no sliced head and no per-module event-id/alias recomputation.
    signal.signalSignature = [
      reclassifiedCategoryKey,
      'review',
      ...signal.evidenceRefs.map(evidenceRefStableKey).filter(Boolean).sort(),
    ]
      .filter(Boolean)
      .join(':');
  }

  signal.title = statement;
  signal.summary = statement;
  signal.evidenceRefs = evidenceRefs;
  signal.relatedEventIds = [
    ...new Set(evidenceRefs.map((ref) => ref.eventId).filter((id): id is string => Boolean(id))),
  ];
  signal.diagnosticRationale = verdict.rationale ?? statement;
  signal.metadata = {
    ...signal.metadata,
    review: {
      causalRole: draft.causalRole,
      parentSignalId: draft.parentSignalId,
      supportingFactIds: [...draft.evidenceFactIds],
      contradictingFactIds: [...draft.contradictingFactIds],
      criterionIds: [...(draft.criterionIds ?? [])],
      proofMode: draft.proofMode ?? null,
      originalCategoryKey,
      finalCategoryKey: reclassifiedCategoryKey ?? originalCategoryKey,
      reclassified: Boolean(reclassifiedCategoryKey),
      ...(typeof verdict.confidence === 'number' ? { confidence: verdict.confidence } : {}),
    },
  };
}
