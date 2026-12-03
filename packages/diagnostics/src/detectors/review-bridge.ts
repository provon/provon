import { signatureToken } from '../trajectory/projection.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { DiagnosticSignal } from '../signals/types.js';
import { buildSignal } from './signal-builder.js';
import type { Observation } from './observation.js';
import type { DiagnosticDetector } from './detector.js';
import type { EvidenceCue } from './cue.js';

/**
 * Review boundary bridge.
 *
 * This is the SINGLE place that turns the detection layer's thin, neutral
 * products (closed observations + neutral cues) into the richer `DiagnosticSignal`
 * shape the existing model-review pipeline consumes. All review/presentation
 * baggage the old detectors each hand-assembled — numeric score/confidence,
 * handoff, aggregation — is materialized HERE, centrally, never in an individual
 * detector.
 *
 *  - Closed observations become `mechanical_predicate` / `verifiable_predicate`
 *    signals (the model then confirms / reclassifies / dismisses them).
 *  - Neutral cues become, ONLY when a review runs, `lexical_lead` review
 *    candidates routed under the emitting detector's static `reviewLens`. They carry
 *    no verdict confidence; they are work-queue items for the model. On the
 *    rule-signals profile these are never built (cues stay bundled, unsurfaced).
 *
 * The repair hint / root-cause location are left null: only the model review
 * fills them. The objective {@link Observation.basis} becomes the rationale.
 */

// Fixed review-queue scores for mechanically-closed observations. The rule
// path ignores scores entirely; under review these only need to clear the
// static floors before the model re-adjudicates and re-scores.
const MECHANICAL_REVIEW_SCORE = 0.8;
const MECHANICAL_REVIEW_CONFIDENCE = 0.9;
// Cue candidates have no mechanical confidence; they sit at the floor and rely on
// the model to adjudicate.
const CUE_REVIEW_SCORE = 0.4;
const CUE_REVIEW_CONFIDENCE = 0.6;

/** Map one closed observation to the rich signal the review pipeline expects. */
export function observationToSignal(
  observation: Observation,
  conversation: DiagnosticTrajectory,
): DiagnosticSignal {
  const hasAssertion = observation.assertion !== null;
  const anchorNode = observation.anchor?.eventId
    ? (conversation.events.find((event) => event.eventId === observation.anchor?.eventId) ?? null)
    : null;
  return buildSignal(conversation, conversation.conversationId, {
    categoryKey: observation.categoryKey,
    signalSignature: observation.signature,
    severity: observation.severity,
    score: MECHANICAL_REVIEW_SCORE,
    confidence: MECHANICAL_REVIEW_CONFIDENCE,
    title: observation.title,
    summary: observation.summary,
    diagnosticRationale: observation.basis,
    remediationHint: null,
    evidenceRefs: observation.evidenceRefs,
    anchorNode,
    observedParticipant: observation.observedParticipant,
    stage: observation.stage,
    attribution: observation.attribution,
    reviewFamily: observation.reviewFamily,
    evidenceKind: hasAssertion ? 'verifiable_predicate' : 'mechanical_predicate',
    metadata: {
      ...observation.metadata,
      detectorKey: observation.detectorKey,
      ...(observation.recovered ? { recovered: true } : {}),
      assertion: observation.assertion ?? undefined,
    },
  });
}

const CUE_SUMMARY: Record<EvidenceCue['marker'], string> = {
  negative_wording:
    'An event carries negative or failure wording that may indicate an unresolved problem.',
  completion_claim_wording:
    'An event declares completion or success that may need verification against evidence.',
  uncertainty_wording: 'An event hedges or self-reports uncertainty about the outcome.',
  tests_deselected: 'A test run reports deselected/skipped tests while completion was claimed.',
  handoff_instruction: 'An explicit delegation/handoff instruction was emitted.',
  handoff_result_unclear: 'A delegated turn ended without an adopted result.',
  missing_step_wording:
    'Wording suggests a planned or required step or verification was not performed.',
  unsupported_claim_wording: 'A terminal claim is made without obvious supporting evidence.',
  non_completion_wording: 'The text states the requested outcome was not obtained.',
};

/**
 * Group neutral cues into review-queue lexical candidates: one candidate per
 * (routing type, anchor event) so the model gets a focused, de-duplicated work
 * item rather than one noisy signal per marker. Purely a review-boundary view.
 */
export function cueReviewSignals(
  cues: readonly EvidenceCue[],
  detectors: readonly DiagnosticDetector[],
  conversation: DiagnosticTrajectory,
): DiagnosticSignal[] {
  const lensByDetector = new Map<string, DiagnosticDetector['findingType']>();
  for (const detector of detectors)
    lensByDetector.set(detector.key, detector.reviewLens ?? detector.findingType);

  const groups = new Map<string, { type: DiagnosticDetector['findingType']; cue: EvidenceCue }>();
  for (const cue of cues) {
    const type = lensByDetector.get(cue.detectorKey);
    if (!type) continue;
    const groupKey = `${type}:${cue.eventId}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { type, cue });
  }

  return [...groups.values()].map(({ type, cue }) => {
    const event =
      conversation.events.find((candidate) => candidate.eventId === cue.eventId) ?? null;
    const ref = event
      ? {
          eventId: event.eventId,
          traceId: event.traceId,
          spanId: event.spanId,
          stepIndex: event.stepIndex,
          source: event.source === 'message' ? ('message' as const) : ('span' as const),
        }
      : {
          eventId: cue.eventId,
          traceId: null,
          spanId: cue.spanId,
          stepIndex: cue.stepIndex,
          source: 'span' as const,
        };
    return buildSignal(conversation, conversation.conversationId, {
      categoryKey: type,
      signalSignature: signatureToken(`cue:${cue.detectorKey}:${cue.marker}:${cue.eventId}`),
      severity: 'medium',
      score: CUE_REVIEW_SCORE,
      confidence: CUE_REVIEW_CONFIDENCE,
      title: 'Review cue: ' + cue.marker.replaceAll('_', ' '),
      summary: CUE_SUMMARY[cue.marker],
      diagnosticRationale: cue.quote ? `Neutral marker (${cue.marker}): "${cue.quote}"` : null,
      remediationHint: null,
      evidenceRefs: [ref],
      anchorNode: event,
      evidenceKind: 'lexical_lead',
      metadata: { cueMarker: cue.marker, cueDetector: cue.detectorKey, cuePayload: cue.payload },
    });
  });
}
