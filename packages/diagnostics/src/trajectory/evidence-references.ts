import type {
  DiagnosticEvidenceRef,
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
} from '../trajectory/model.js';

// ---------------------------------------------------------------------------
// Stable event-id resolution — the single implementation.
//
// Event ids, span ids and sequences all resolve through these helpers. Diagnosis
// modules must not re-scan `evidenceRefs` or re-key an event id inline.
// Review-specific fact resolution belongs in `review/fact-references.ts`.
// ---------------------------------------------------------------------------

/** Find the event carrying this eventId, or null. */
export function findEventByEventId(
  trajectory: DiagnosticTrajectory,
  eventId: string,
): DiagnosticTrajectoryEvent | null {
  return trajectory.events.find((event) => event.eventId === eventId) ?? null;
}

/** Find the event at this sequence, or null. */
export function findEventBySequence(
  trajectory: DiagnosticTrajectory,
  sequence: number,
): DiagnosticTrajectoryEvent | null {
  return trajectory.events.find((event) => event.sequence === sequence) ?? null;
}

/** Resolve an evidence ref back to the trajectory event it points at, or null. */
export function eventForRef(
  ref: DiagnosticEvidenceRef,
  trajectory: DiagnosticTrajectory,
): DiagnosticTrajectoryEvent | null {
  if (ref.eventId) return findEventByEventId(trajectory, ref.eventId);
  if (ref.spanId) return trajectory.events.find((event) => event.spanId === ref.spanId) ?? null;
  if (ref.stepIndex !== null && ref.stepIndex !== undefined) {
    return findEventBySequence(trajectory, ref.stepIndex);
  }
  return null;
}

/**
 * Deterministic, stable identity key for one evidence ref — the single place
 * that turns a ref into a comparable string. Prefer event id, then span id, then
 * a step anchor. Used wherever a signature/fingerprint has to cite evidence, so
 * no module re-derives its own alias or event-id key.
 */
export function evidenceRefStableKey(ref: DiagnosticEvidenceRef): string {
  if (ref.eventId) return `event:${ref.eventId}`;
  if (ref.spanId) return `span:${ref.spanId}`;
  if (ref.stepIndex !== null && ref.stepIndex !== undefined) return `step:${ref.stepIndex}`;
  return '';
}

/** Span id carried by the typed event, falling back to its evidence refs. */
export function nodeSpanId(node: DiagnosticTrajectoryEvent): string | null {
  return node.spanId ?? node.evidenceRefs.find((ref) => ref.spanId)?.spanId ?? null;
}

/** Stable event id carried by the typed event. */
export function nodeEventId(node: DiagnosticTrajectoryEvent): string {
  return node.eventId;
}

/** Match a node against a loose string source reference (event/span/step id). */
export function nodeMatchesStringRef(node: DiagnosticTrajectoryEvent, ref: string): boolean {
  for (const r of node.evidenceRefs) {
    if (ref === r.eventId) return true;
    if (ref === r.spanId) return true;
    if (r.stepIndex !== null && r.stepIndex !== undefined && String(r.stepIndex) === ref)
      return true;
  }
  const ev = nodeEventId(node);
  if (ev && ref === ev) return true;
  const span = nodeSpanId(node);
  if (span && ref === span) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Source-agnostic anchor selection
//
// A finding exports exactly one anchor — the event that actually establishes
// its predicate — plus a few related locations. These pure helpers rank
// candidate events on structured fields only (never transcript prose), so every
// detector and the export projection agree on which event leads.
// ---------------------------------------------------------------------------

/** Combined body text available on a node, for information-content ranking. */
export function eventBodyText(node: DiagnosticTrajectoryEvent): string {
  return [node.title, node.inputPreview, node.outputPreview, node.content]
    .filter((value): value is string => Boolean(value))
    .join('\n');
}

/** Whitespace-collapsed body length: how much distinct content a turn carries. */
export function eventBodyLength(node: DiagnosticTrajectoryEvent): number {
  return eventBodyText(node).replace(/\s+/g, ' ').trim().length;
}

/**
 * Whether the node mechanically establishes / evidences a predicate: an explicit
 * error node, an error-status result, or a negative (failed) result. Source-
 * agnostic — reads only structured node fields.
 */
export function eventIsConclusive(node: DiagnosticTrajectoryEvent): boolean {
  return node.kind === 'error' || node.status === 'error' || node.isNegativeResult;
}

/**
 * Information score: a conclusive (failure / key-result) node outranks every
 * neutral node regardless of length; within a tier, the longer deduped body
 * carries more of the predicate. Deterministic and source-agnostic.
 */
export function eventInformationScore(node: DiagnosticTrajectoryEvent): number {
  return (eventIsConclusive(node) ? 1_000_000 : 0) + eventBodyLength(node);
}

/**
 * Order two candidate anchor events: returns a negative number when `a` ranks
 * ahead of `b`. Higher information score wins; a tie breaks to the earlier
 * sequence so selection is stable and the first occurrence wins ties.
 */
export function compareAnchorCandidates(
  a: DiagnosticTrajectoryEvent,
  b: DiagnosticTrajectoryEvent,
): number {
  const scoreDelta = eventInformationScore(b) - eventInformationScore(a);
  if (scoreDelta !== 0) return scoreDelta;
  const sequenceA = a.sequence ?? Number.MAX_SAFE_INTEGER;
  const sequenceB = b.sequence ?? Number.MAX_SAFE_INTEGER;
  return sequenceA - sequenceB;
}

/**
 * The single event that establishes the predicate: the most conclusive, then the
 * longest deduped body, ties to the earliest sequence. Returns null for an empty
 * pool. This is the source-agnostic anchor — a finding leads with this one event,
 * not the boundary turn the trajectory happened to start on.
 */
export function selectAnchor(
  events: readonly DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent | null {
  let best: DiagnosticTrajectoryEvent | null = null;
  for (const node of events) {
    if (best === null || compareAnchorCandidates(node, best) < 0) best = node;
  }
  return best;
}

/**
 * Pick the single most informative turn standing for one loop / repetition
 * cluster. A cluster's first and last repeats are usually thin boundary turns;
 * the turn that actually carries the failure / key result (or, failing that, the
 * longest deduped body) is the representative, so an internal gold anchor is
 * chosen instead of a head/tail boundary.
 *
 * Tie-break differs from `selectAnchor`: when two members carry the same
 * information score, an interior member beats a head/tail boundary, so the
 * representative is never blindly the first or last repeat. Pure and
 * source-agnostic. Returns null for an empty pool.
 */
export function representativeEvent(
  events: readonly DiagnosticTrajectoryEvent[],
): DiagnosticTrajectoryEvent | null {
  if (events.length === 0) return null;
  const midpoint = (events.length - 1) / 2;
  let bestIndex = 0;
  let bestScore = eventInformationScore(events[0]!);
  for (let i = 1; i < events.length; i += 1) {
    const score = eventInformationScore(events[i]!);
    const currentDistance = Math.abs(i - midpoint);
    const bestDistance = Math.abs(bestIndex - midpoint);
    if (score > bestScore || (score === bestScore && currentDistance < bestDistance)) {
      bestIndex = i;
      bestScore = score;
    }
  }
  return events[bestIndex]!;
}

// ---------------------------------------------------------------------------
// Published-evidence ordering
//
// The exported finding lists its evidence in a deterministic, source-agnostic
// order. This replaces a naive `slice(0, n)` head: the reader meets the
// conclusive failure first, then the action that triggered it, then the terminal
// declaration, and only then the remaining causal neighbors / supporting roles.
// Internal signal evidence refs are never mutated — this returns a new ordering.
// ---------------------------------------------------------------------------

/** Lower tier = leads the published list. */
const EVIDENCE_TIER = {
  /** A conclusively failing event (error status / negative result / error kind). */
  directFailure: 0,
  /** The triggering operation / mutation call. */
  triggerAction: 1,
  /** The terminal / final-answer declaration. */
  terminalDeclaration: 2,
  /** Everything else: causal neighbors and supporting roles. */
  contextual: 3,
} as const;

function publishedEvidenceTier(
  ref: DiagnosticEvidenceRef,
  trajectory: DiagnosticTrajectory,
): number {
  const event = eventForRef(ref, trajectory);
  if (!event) return EVIDENCE_TIER.contextual;
  if (eventIsConclusive(event)) return EVIDENCE_TIER.directFailure;
  if (event.kind === 'tool_call' || event.isMutationStep) return EVIDENCE_TIER.triggerAction;
  if (event.isFinalAnswer) return EVIDENCE_TIER.terminalDeclaration;
  return EVIDENCE_TIER.contextual;
}

function refSequence(ref: DiagnosticEvidenceRef, trajectory: DiagnosticTrajectory): number {
  const event = eventForRef(ref, trajectory);
  return event?.sequence ?? Number.MAX_SAFE_INTEGER;
}

function refKey(ref: DiagnosticEvidenceRef): string {
  return `${ref.eventId ?? ''}:${ref.spanId ?? ''}:${ref.stepIndex ?? ''}:${ref.source}`;
}

/** A ref with no concrete anchor at all (only the conversation alias) sorts last. */
function anchorRank(ref: DiagnosticEvidenceRef): number {
  return ref.eventId || ref.spanId || ref.stepIndex !== null ? 0 : 1;
}

/**
 * Deterministic order for the PUBLISHED finding evidence list:
 * direct failure → trigger action → terminal declaration → causal adjacency /
 * role diversity. Within a tier, a ref that carries a concrete anchor (event /
 * span / step) precedes the bare conversation alias; ties then break to the
 * earlier sequence, then a stable ref key. The order is reproducible and never
 * depends on incidental insertion order, and the input list is not mutated.
 */
export function orderPublishedEvidence(
  refs: readonly DiagnosticEvidenceRef[],
  trajectory: DiagnosticTrajectory,
): DiagnosticEvidenceRef[] {
  return [...refs].sort((a, b) => {
    const tierDelta = publishedEvidenceTier(a, trajectory) - publishedEvidenceTier(b, trajectory);
    if (tierDelta !== 0) return tierDelta;
    const anchorDelta = anchorRank(a) - anchorRank(b);
    if (anchorDelta !== 0) return anchorDelta;
    const sequenceDelta = refSequence(a, trajectory) - refSequence(b, trajectory);
    if (sequenceDelta !== 0) return sequenceDelta;
    return refKey(a).localeCompare(refKey(b));
  });
}
