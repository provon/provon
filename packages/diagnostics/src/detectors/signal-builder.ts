import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { hashDiagnosticsId } from '../identities/derived.js';
import { dedupeEvidenceRefs, signatureToken } from '../trajectory/projection.js';
import { clamp01 } from '../findings/severity.js';
import { findingTypeDescriptor } from '../taxonomy/finding-types.js';
import type { FindingAttribution, FindingStage, FindingType } from '../taxonomy/finding-types.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import type {
  DiagnosticTrajectoryEvent,
  DiagnosticTrajectory,
  DiagnosticEvidenceRef,
} from '../trajectory/model.js';
import type { FindingSeverity } from '../findings/types.js';
import type { DiagnosticSignal, EvidenceKind } from '../signals/types.js';

// ---------------------------------------------------------------------------
// Signal construction
// ---------------------------------------------------------------------------

export interface BuildSignalInput {
  categoryKey: FindingType;
  signalSignature: string;
  severity: FindingSeverity;
  score: number;
  confidence: number;
  title: string;
  summary: string;
  diagnosticRationale: string | null;
  remediationHint: string | null;
  evidenceRefs: DiagnosticEvidenceRef[];
  /**
   * Explicit anchor node. The exported finding leads with this event (one
   * `anchor` plus a few `related` locations). When omitted, the first evidence
   * ref is used.
   */
  anchorNode?: DiagnosticTrajectoryEvent | null;
  observedParticipant?: string | null;
  /** Override the type-default stage. */
  stage?: FindingStage;
  /** Override the type-default attribution. */
  attribution?: FindingAttribution;
  /** Override the type-default evidence-closure family. */
  reviewFamily?: ReviewFamily;
  /**
   * The kind of evidence that establishes this signal's predicate. Defaults to
   * 'lexical_lead' (fail-closed): a signal that establishes its predicate only
   * through a lexical seed is withheld in the deterministic pipeline and routed
   * to review rather than published.
   */
  evidenceKind?: EvidenceKind;
  metadata?: Record<string, unknown>;
  causality?: {
    kind: 'independent' | 'consequence';
    causedBy?: string[];
  };
}

/**
 * Build a deterministic DiagnosticSignal.
 *
 * The ID is derived from `[conversationId, categoryKey, signalSignature,
 * ...evidenceIds]` — never from a clock — so the same conversation always
 * yields the same signal IDs.
 */
export function buildSignal(
  conversation: DiagnosticTrajectory,
  conversationId: string,
  input: BuildSignalInput,
): DiagnosticSignal {
  const evidenceRefs = dedupeEvidenceRefs(input.evidenceRefs);
  const metadata = input.metadata ?? {};
  const anchor = input.anchorNode
    ? anchorFromRefs(input.anchorNode.evidenceRefs, conversation)
    : anchorFromRefs(evidenceRefs, conversation);
  const descriptor = findingTypeDescriptor(input.categoryKey);
  return {
    id: hashDiagnosticsId('dgsg', [
      conversationId,
      input.categoryKey,
      input.signalSignature,
      ...evidenceIds(evidenceRefs),
    ]),
    categoryKey: input.categoryKey,
    stage: input.stage ?? descriptor.stage,
    attribution: input.attribution ?? descriptor.attribution,
    reviewFamily: input.reviewFamily ?? descriptor.primaryReviewFamily,
    evidenceKind: input.evidenceKind ?? 'lexical_lead',
    observedParticipant:
      input.observedParticipant === undefined
        ? observedParticipantForRefs(conversation, evidenceRefs)
        : input.observedParticipant,
    title: input.title,
    summary: input.summary,
    severity: input.severity,
    score: clamp01(input.score),
    confidence: clamp01(input.confidence),
    signalSignature: input.signalSignature,
    evidenceRefs,
    causality: {
      kind: input.causality?.kind ?? 'independent',
      causedBy: input.causality?.causedBy ?? [],
    },
    anchor,
    rootCauseLocation: null,
    diagnosticRationale: input.diagnosticRationale,
    remediationHint: input.remediationHint,
    relatedEventIds: [
      ...new Set(evidenceRefs.map((ref) => ref.eventId).filter((id): id is string => Boolean(id))),
    ],
    metadata,
    handoff: {
      aggregationKey: `${input.categoryKey}:${input.signalSignature}`,
      evidenceChain: evidenceRefs,
      anchor,
      tool: toolLifecycleForAnchor(input.anchorNode ?? anchor, conversation),
    },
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

/**
 * Derive the tool-lifecycle handoff for a signal's anchor from the trajectory
 * event it points at. Purely structural — no tool names or outcomes are
 * hardcoded; we read the event's own role/status/mutation flags. When the anchor
 * is not a tool step the handoff still carries the role/outcome it can observe.
 */
function toolLifecycleForAnchor(
  anchor: DiagnosticTrajectoryEvent | EvidenceLocation | null,
  conversation: DiagnosticTrajectory,
): import('../signals/types.js').ToolLifecycleHandoff {
  const eventId = anchor && 'eventId' in anchor ? anchor.eventId : null;
  const node = eventId
    ? (conversation.events.find((candidate) => candidate.eventId === eventId) ?? null)
    : null;
  if (!node) {
    return { role: null, outcome: null, sideEffect: null, committedAction: null };
  }
  return {
    role: node.participantRole ?? (node.toolName ? 'tool' : (node.role ?? null)),
    outcome: node.status,
    sideEffect: node.isMutationStep ? 'mutates_external_state' : 'read_only',
    committedAction: node.isVerificationStep ? 'verified' : null,
  };
}

// ---------------------------------------------------------------------------
// Anchor & actor resolution
// ---------------------------------------------------------------------------

export function anchorFromRefs(
  refs: readonly DiagnosticEvidenceRef[],
  conversation: DiagnosticTrajectory,
): EvidenceLocation | null {
  const ref = refs.find((r) => r.eventId || r.spanId || r.stepIndex !== null) ?? refs[0];
  if (!ref) return null;
  const traceId = ref.traceId ?? conversation.traceIds[0] ?? null;
  return {
    conversationId: conversation.conversationId,
    eventId: ref.eventId,
    traceId,
    spanId: ref.spanId,
    stepIndex: ref.stepIndex,
    source: ref.source,
    quotes: [],
    coverage: {
      sampledStepCount: conversation.coverage.sampledStepCount,
      totalStepCount: conversation.coverage.totalStepCount,
      omittedStepCount: conversation.coverage.omittedStepCount,
    },
  };
}

export function observedParticipantForRefs(
  conversation: DiagnosticTrajectory,
  refs: readonly DiagnosticEvidenceRef[],
): string | null {
  for (const ref of refs) {
    const node = conversation.events.find((candidate) =>
      candidate.evidenceRefs.some(
        (er) =>
          (ref.eventId && er.eventId === ref.eventId) ||
          (!ref.eventId && ref.spanId && er.spanId === ref.spanId),
      ),
    );
    const participant = participantNameFromNode(node);
    if (participant) return participant;
  }
  return null;
}

export function participantNameFromNode(
  node: DiagnosticTrajectoryEvent | null | undefined,
): string | null {
  if (!node) return null;
  if (node.toolName) return node.toolName;
  if (node.participantName) return node.participantName;
  if (node.role) return node.role;
  return null;
}

// ---------------------------------------------------------------------------
// Causal metadata helpers
// ---------------------------------------------------------------------------

export function causalMetadata(
  groupKey: string,
  options: { causedByEventId?: string | null; anchorSequence?: number | null } = {},
): Record<string, unknown> {
  return {
    causalGroupKey: groupKey,
    causedByEventId: options.causedByEventId ?? null,
    causalAnchorSequence: options.anchorSequence ?? null,
  };
}

export function participantCausalGroup(participant: string | null | undefined): string {
  return `participant:${signatureToken(participant ?? 'unknown')}`;
}

// ---------------------------------------------------------------------------
// Evidence ref & node utilities
// ---------------------------------------------------------------------------

export function firstEventIdForNode(node: DiagnosticTrajectoryEvent): string | null {
  return node.evidenceRefs.find((ref) => ref.eventId)?.eventId ?? null;
}

export function nodeEvidenceText(node: DiagnosticTrajectoryEvent): string {
  return [node.title, node.toolName, node.content].filter(Boolean).join('\n');
}

export function evidenceRefForEventId(
  conversation: DiagnosticTrajectory,
  eventId: string,
): DiagnosticEvidenceRef | null {
  for (const node of conversation.events) {
    const ref = node.evidenceRefs.find((candidate) => candidate.eventId === eventId);
    if (ref) return ref;
  }
  return null;
}

export function isEvidenceRef(value: DiagnosticEvidenceRef | null): value is DiagnosticEvidenceRef {
  return value !== null;
}

// ---------------------------------------------------------------------------
// Trajectory-event → evidence-ref conversion (coordination support)
// ---------------------------------------------------------------------------

export function trajectoryEventRef(event: DiagnosticTrajectoryEvent): DiagnosticEvidenceRef {
  return {
    eventId: event.eventId,
    traceId: event.traceId,
    spanId: event.spanId,
    stepIndex: event.stepIndex,
    source: event.source === 'message' ? 'message' : 'span',
  };
}

export function eventRef(
  conversation: DiagnosticTrajectory,
  event: DiagnosticTrajectoryEvent,
): DiagnosticEvidenceRef {
  return evidenceRefForEventId(conversation, event.eventId) ?? trajectoryEventRef(event);
}

export function participantName(event: DiagnosticTrajectoryEvent): string | null {
  return event.participantName ?? event.participantId ?? null;
}

export function isMatchingParticipant(event: DiagnosticTrajectoryEvent, target: string): boolean {
  const normalized = normalizeParticipantName(target);
  return [event.participantName, event.participantId, event.toolName]
    .filter((value): value is string => Boolean(value))
    .some((value) => normalizeParticipantName(value) === normalized);
}

/**
 * Normalize a participant/tool name for fuzzy matching.
 *
 * Pure exact-match false-positives on naming drift: the same subagent may be
 * recorded as "researcher", "Researcher", or "researcher-1" across spans. We
 * lowercase and strip trailing numeric suffixes and generic agent/worker
 * suffixes so those resolve to the same participant. Callers that need
 * deployment-specific aliases inject them through `toolBehavior`/settings; this
 * is only the structural normalization.
 */
export function normalizeParticipantName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[-_]?(?:subagent|agent|worker|assistant|bot)\d*$/, '')
    .replace(/[-_]\d+$/, '')
    .trim();
}
