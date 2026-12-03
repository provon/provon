import type {
  EvidenceLocation,
  EvidenceReference,
  EvidenceWindow,
} from '@provon/observability/evidence/reference';
import { hashDiagnosticsId } from '../../identities/derived.js';
import { FINDING_CLUSTER_FINGERPRINT_VERSION } from '../../findings/types.js';
import type { DiagnosticTrajectory, DiagnosticEvidenceRef } from '../../trajectory/model.js';
import type {
  ConversationDiagnosisOutcome,
  FindingObservationRelationCandidate,
  FindingCandidate,
} from '../../findings/types.js';
import type { DiagnosticSignal, EvaluatedSignal } from '../../signals/types.js';
import type { ReviewAuditCounters } from '../review-audit.js';

export interface FindingCandidateProjection {
  findings: FindingCandidate[];
  causalRelations: FindingObservationRelationCandidate[];
}

/** Project only published signal assessments into Finding observations. */
export function projectFindingCandidates(input: {
  assessments: readonly EvaluatedSignal[];
  trajectory: DiagnosticTrajectory;
  window: EvidenceWindow;
  /**
   * Whether to emit observation->root causal relations. reviewed-diagnosis sets
   * this true (it builds root/symptom roles); rule-signals sets it false so its
   * findings are flat regardless of any stray observation role an assessment may
   * carry. This is explicit, not implicit in whether tiering ran.
   */
  emitCausalRelations: boolean;
  diagnosis: {
    policyVersion: string;
    diagnosisInputHash: string;
    outcome: ConversationDiagnosisOutcome;
    confidence: number;
    reviewerRefs: readonly string[];
    usedModelReview: boolean;
    usedCachedReview: boolean;
    reviewError: string | null;
    reviewAudit: ReviewAuditCounters;
    reviewMetadata: Record<string, unknown>;
    coverage: DiagnosticTrajectory['coverage'];
    diagnosticTrajectoryVersion: DiagnosticTrajectory['version'];
  };
}): FindingCandidateProjection {
  const confirmed = input.assessments.filter(
    (
      assessment,
    ): assessment is EvaluatedSignal & {
      decision: Extract<EvaluatedSignal['decision'], { status: 'confirmed' }>;
    } => assessment.decision.status === 'confirmed',
  );
  const leads = input.assessments.filter(
    (
      assessment,
    ): assessment is EvaluatedSignal & {
      decision: Extract<EvaluatedSignal['decision'], { status: 'lead' }>;
    } => assessment.decision.status === 'lead',
  );

  const findings = [...confirmed, ...leads].map((assessment) => {
    const signal = assessment.signal;
    const rootCause = rootCauseAssessmentForSignal(signal);
    const signature = signal.signalSignature;
    const observationFingerprint = hashDiagnosticsId('dgob', [
      input.trajectory.conversationId,
      signal.categoryKey,
      signature,
      observationAnchor(signal, rootCause.decisiveEventId),
    ]);
    const clusterFingerprint = hashDiagnosticsId('dgcf', [
      FINDING_CLUSTER_FINGERPRINT_VERSION,
      signal.categoryKey,
      signature,
    ]);
    return {
      id: hashDiagnosticsId('dgfp', [input.trajectory.conversationId, observationFingerprint]),
      admissionSource:
        assessment.decision.status === 'confirmed' && assessment.decision.source === 'review'
          ? ('model' as const)
          : ('deterministic' as const),
      severity: signal.severity,
      score: signal.score,
      confidence: rootCause.confidence,
      title: signal.title,
      summary: signal.summary,
      rootCauseSummary: rootCause.reason,
      suggestedFix: rootCause.suggestedFix,
      rootCauseLocation: signal.rootCauseLocation ?? signal.anchor,
      categoryKey: signal.categoryKey,
      stage: signal.stage,
      attribution: signal.attribution,
      signalSignature: signal.signalSignature,
      clusterFingerprint,
      observationFingerprint,
      observationRole: assessment.observationRole,
      status: assessment.decision.status === 'lead' ? ('lead' as const) : ('confirmed' as const),
      displayRank:
        assessment.decision.status === 'lead'
          ? -1
          : ((signal.metadata.displayRank as number | undefined) ?? 0),
      evidence: signalEvidence(signal, input.trajectory),
      window: input.window,
      metadata: {
        categoryKey: signal.categoryKey,
        observedParticipant: signal.observedParticipant,
        failedActor: rootCause.failedActor,
        signalSignature: signal.signalSignature,
        diagnostics: {
          signalMetadata: signal.metadata,
          decisiveEventId: rootCause.decisiveEventId,
          diagnosticRationale: signal.diagnosticRationale,
          clusterSignature: signature,
          clusterFingerprint,
          observationFingerprint,
          analysis: {
            outcome: input.diagnosis.outcome,
            confidence: input.diagnosis.confidence,
            reviewerRefs: [...input.diagnosis.reviewerRefs],
            usedModelReview: input.diagnosis.usedModelReview,
            usedCachedReview: input.diagnosis.usedCachedReview,
            reviewError: input.diagnosis.reviewError,
            reviewAudit: { ...input.diagnosis.reviewAudit },
            reviewMetadata: { ...input.diagnosis.reviewMetadata },
          },
          evidence: {
            inputHash: input.diagnosis.diagnosisInputHash,
            diagnosticTrajectoryVersion: input.diagnosis.diagnosticTrajectoryVersion,
          },
          coverage: input.diagnosis.coverage,
        },
        policy: { version: input.diagnosis.policyVersion },
      },
    };
  });

  const observationBySignalId = new Map(
    confirmed.map((assessment, index) => [
      assessment.signal.id,
      findings[index]!.observationFingerprint,
    ]),
  );
  const causalRelations: FindingObservationRelationCandidate[] = [];
  if (input.emitCausalRelations) {
    for (const assessment of confirmed) {
      if (assessment.observationRole !== 'symptom' || !assessment.rootSignalId) continue;
      const rootObservationFingerprint = observationBySignalId.get(assessment.rootSignalId);
      const symptomObservationFingerprint = observationBySignalId.get(assessment.signal.id);
      if (!rootObservationFingerprint || !symptomObservationFingerprint) continue;
      const root = confirmed.find((candidate) => candidate.signal.id === assessment.rootSignalId);
      causalRelations.push({
        rootObservationFingerprint,
        symptomObservationFingerprint,
        confidence: root?.signal.confidence ?? assessment.signal.confidence,
      });
    }
  }

  // Presentation order: confirmed findings ascending by displayRank (stable on
  // ties, so equal ranks keep assessment order); leads always render after every
  // confirmed finding, in their original relative order.
  const confirmedFindings = findings.filter((finding) => finding.status === 'confirmed');
  const leadFindings = findings.filter((finding) => finding.status === 'lead');
  confirmedFindings.sort((left, right) => left.displayRank - right.displayRank);

  return { findings: [...confirmedFindings, ...leadFindings], causalRelations };
}

interface RootCauseAssessment {
  categoryKey: string;
  failedActor: string | null;
  decisiveEventId: string | null;
  reason: string;
  confidence: number;
  suggestedFix: string | null;
}

function rootCauseAssessmentForSignal(signal: DiagnosticSignal): RootCauseAssessment {
  const decisiveEventId =
    signal.rootCauseLocation?.eventId ??
    signal.anchor?.eventId ??
    signal.evidenceRefs.find((ref) => ref.eventId)?.eventId ??
    null;
  return {
    categoryKey: signal.categoryKey,
    failedActor: signal.observedParticipant,
    decisiveEventId,
    reason: signal.diagnosticRationale ?? signal.title,
    confidence: signal.confidence,
    suggestedFix: signal.remediationHint,
  };
}

function observationAnchor(signal: DiagnosticSignal, decisiveEventId: string | null): string {
  if (decisiveEventId) return `event:${decisiveEventId}`;
  const ref =
    signal.evidenceRefs.find((candidate) => candidate.eventId || candidate.spanId) ??
    signal.evidenceRefs[0];
  if (ref?.eventId) return `event:${ref.eventId}`;
  if (ref?.spanId) return `span:${ref.spanId}`;
  return 'conversation';
}

function signalEvidence(
  signal: DiagnosticSignal,
  conversation: DiagnosticTrajectory,
): EvidenceReference[] {
  const seen = new Set<string>();
  const out: EvidenceReference[] = [];
  // The detector owns the published evidence order: each detector places its
  // predicate-establishing anchor first, then the boundary / corroborating refs
  // most likely to ground the finding (e.g. a loop's first and last repeat).
  // Re-sorting here by event "conclusiveness" reorders those deliberately chosen
  // boundary refs against lexical noise (an arbitrary middle iteration flagged
  // negative) and drops the boundary refs the export's 3-slot cap needs. Internal
  // signal refs are not mutated.
  for (const ref of signal.evidenceRefs) {
    const key = `${ref.source}:${ref.eventId ?? ''}:${ref.traceId ?? ''}:${ref.spanId ?? ''}:${ref.stepIndex ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const event = eventForRef(conversation, ref);
    out.push({
      kind: ref.spanId ? 'span' : 'trace',
      // A ref that only carries a stepIndex must identify the step itself: two
      // such refs in the same conversation would otherwise collapse onto the
      // identical `conversation:<id>` alias. Only a ref with no event/span/step
      // anchor at all falls back to the conversation-level alias.
      ref: ref.eventId
        ? `event:${ref.eventId}`
        : ref.spanId
          ? `span:${ref.spanId}`
          : ref.stepIndex !== null
            ? `step:${conversation.conversationId}:${ref.stepIndex}`
            : `conversation:${conversation.conversationId}`,
      title: event?.title ?? conversation.goal ?? 'Conversation',
      summary: event?.content ?? null,
      url: null,
      location: {
        conversationId: conversation.conversationId,
        eventId: ref.eventId,
        traceId: ref.traceId,
        spanId: ref.spanId,
        stepIndex: ref.stepIndex,
        source: ref.source,
        quotes: [],
      } as EvidenceLocation,
      metadata: {
        eventId: ref.eventId,
        traceId: ref.traceId,
        spanId: ref.spanId,
        stepIndex: ref.stepIndex,
      },
    });
  }
  return out;
}

function eventForRef(
  conversation: DiagnosticTrajectory,
  ref: DiagnosticEvidenceRef,
): DiagnosticTrajectory['events'][number] | undefined {
  if (ref.eventId) return conversation.events.find((event) => event.eventId === ref.eventId);
  if (ref.spanId) return conversation.events.find((event) => event.spanId === ref.spanId);
  if (ref.stepIndex !== null)
    return conversation.events.find((event) => event.sequence === ref.stepIndex);
  return undefined;
}
