import { hashDiagnosticsId } from '../identities/derived.js';
import { dedupeEvidenceRefs } from '../trajectory/projection.js';
import { findingTypeDescriptor } from '../taxonomy/finding-types.js';
import type { FindingStage, FindingAttribution, FindingType } from '../taxonomy/finding-types.js';
import type {
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
  DiagnosticEvidenceRef,
} from '../trajectory/model.js';
import type { FindingSeverity } from '../findings/types.js';
import type { Observation } from './observation.js';
import type { StructuralAssertion } from './assertion.js';
import { anchorFromRefs, observedParticipantForRefs } from './signal-builder.js';

/** Inputs a detector supplies to construct a closed observation. */
export interface BuildObservationInput {
  detectorKey: string;
  categoryKey: FindingType;
  signature: string;
  severity: FindingSeverity;
  title: string;
  summary: string;
  basis?: string | null;
  evidenceRefs: DiagnosticEvidenceRef[];
  /** Explicit anchor event; defaults to the first evidence ref. */
  anchorNode?: DiagnosticTrajectoryEvent | null;
  observedParticipant?: string | null;
  stage?: FindingStage;
  attribution?: FindingAttribution;
  assertion?: StructuralAssertion | null;
  /** Structural recovery assessment; defaults to false. */
  recovered?: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * Build a deterministic {@link Observation}.
 *
 * The id derives from `[conversationId, categoryKey, signature, ...evidenceIds]`
 * — never a clock — so identical trajectories yield identical observations. The
 * evidence/anchor/participant resolution is the same as in the legacy signal
 * builder so grounding is byte-stable during the migration; the scoring/handoff baggage
 * the old builder attached is intentionally gone (it is materialized, if at all,
 * by the review bridge).
 */
export function buildObservation(
  conversation: DiagnosticTrajectory,
  input: BuildObservationInput,
): Observation {
  const evidenceRefs = dedupeEvidenceRefs(input.evidenceRefs);
  const descriptor = findingTypeDescriptor(input.categoryKey);
  const anchor = input.anchorNode
    ? anchorFromRefs(input.anchorNode.evidenceRefs, conversation)
    : anchorFromRefs(evidenceRefs, conversation);
  return {
    id: hashDiagnosticsId('dgsg', [
      conversation.conversationId,
      input.categoryKey,
      input.signature,
      ...evidenceIds(evidenceRefs),
    ]),
    detectorKey: input.detectorKey,
    categoryKey: input.categoryKey,
    stage: input.stage ?? descriptor.stage,
    attribution: input.attribution ?? descriptor.attribution,
    reviewFamily: descriptor.primaryReviewFamily,
    signature: input.signature,
    severity: input.severity,
    title: input.title,
    summary: input.summary,
    basis: input.basis ?? null,
    evidenceRefs,
    anchor,
    observedParticipant:
      input.observedParticipant === undefined
        ? observedParticipantForRefs(conversation, evidenceRefs)
        : input.observedParticipant,
    assertion: input.assertion ?? null,
    recovered: input.recovered ?? false,
    metadata: input.metadata ?? {},
  };
}

function evidenceIds(refs: readonly DiagnosticEvidenceRef[]): string[] {
  return refs
    .map(
      (ref) => ref.eventId ?? ref.spanId ?? (ref.stepIndex !== null ? String(ref.stepIndex) : ''),
    )
    .filter((id) => id !== '')
    .sort();
}
