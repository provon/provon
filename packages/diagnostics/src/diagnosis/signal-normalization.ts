import type { FindingSeverity } from '../findings/types.js';
import type { DiagnosticEvidenceRef } from '../trajectory/model.js';
import { dedupeEvidenceRefs } from '../trajectory/projection.js';
import type { DiagnosticSignal, EvidenceKind, SignalWithholdReason } from '../signals/types.js';

export interface SignalThresholds {
  minScore?: number;
  minConfidence?: number;
}

/**
 * Return the stable publication gate reason when a signal misses the effective
 * score/confidence policy. Equality passes; thresholds are inclusive floors.
 */
export function signalThresholdReason(
  signal: DiagnosticSignal,
  thresholds: SignalThresholds,
): SignalWithholdReason | null {
  if (thresholds.minScore !== undefined && signal.score < thresholds.minScore) {
    return 'score_below_min';
  }
  if (thresholds.minConfidence !== undefined && signal.confidence < thresholds.minConfidence) {
    return 'confidence_below_min';
  }
  return null;
}

export function applySeverityOverride(
  signal: DiagnosticSignal,
  overrides: Partial<Record<string, FindingSeverity>> | undefined,
): DiagnosticSignal {
  if (!overrides) return signal;
  const override = overrides[signal.categoryKey];
  return override ? { ...signal, severity: override } : signal;
}

export function dedupeSignals(signals: DiagnosticSignal[]): DiagnosticSignal[] {
  // 1. Collapse signals that share the explicit (category, task identity) key.
  const seen = new Set<string>();
  const keyed = signals.filter((signal) => {
    const key = signalDedupKey(signal);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // 2. Merge same-category observations that are the SAME underlying problem
  //    across detectors (common primary anchor / high evidence overlap), but
  //    never independent problems.
  return mergeOverlappingSignals(keyed);
}

/** Collapse signals only when they describe the same predicate on the same task. */
export function signalDedupKey(signal: DiagnosticSignal): string {
  const taskKey = signal.metadata.taskIdentity as string | undefined;
  return taskKey ? `${signal.categoryKey}|${taskKey}` : signal.id;
}

// ---------------------------------------------------------------------------
// Safe same-category cross-detector merging
// ---------------------------------------------------------------------------

/**
 * Merge same-category signals that describe the SAME underlying observation.
 *
 * Two signals are mergeable only when ALL hold:
 *  - they share the same `categoryKey`;
 *  - they are NOT independent problems: when both declare an explicit
 *    `metadata.taskIdentity`, the identities must match; and structurally, if
 *    each signal carries evidence events the other does not, they are two
 *    separate observations (e.g. two distinct mutations sharing the same
 *    precondition anchor) and are kept apart;
 *  - their evidence event sets overlap on at least one event, and one signal's
 *    evidence is contained in the other (the richer superset is the same
 *    observation with more context).
 *
 * When merged, the signal carrying the richer evidence set is kept as the base
 * and the merged signal unions `evidenceRefs`, `relatedEventIds` and explicit
 * `causedBy` refs. This never relaxes any quality threshold: signals that do
 * not meet the merge bar are returned untouched, and scores/confidence are
 * carried over from the base signal.
 */
export function mergeOverlappingSignals(signals: DiagnosticSignal[]): DiagnosticSignal[] {
  const merged: DiagnosticSignal[] = [];
  const consumed = new Set<string>();

  for (const signal of signals) {
    if (consumed.has(signal.id)) continue;
    let base = signal;
    for (const other of signals) {
      if (other.id === base.id || consumed.has(other.id)) continue;
      if (!areMergeableObservations(base, other)) continue;
      base = mergeObservation(base, other);
      consumed.add(other.id);
    }
    merged.push(base);
  }
  return merged;
}

function areMergeableObservations(a: DiagnosticSignal, b: DiagnosticSignal): boolean {
  if (a.categoryKey !== b.categoryKey) return false;

  // Independent problems stay separate: both declaring a task identity that
  // differs means two different tasks, not one duplicated observation.
  const taskA = typeof a.metadata.taskIdentity === 'string' ? a.metadata.taskIdentity : null;
  const taskB = typeof b.metadata.taskIdentity === 'string' ? b.metadata.taskIdentity : null;
  if (taskA !== null && taskB !== null && taskA !== taskB) return false;

  const eventsA = evidenceEventIds(a);
  const eventsB = evidenceEventIds(b);
  if (eventsA.size === 0 || eventsB.size === 0) return false;

  let overlapCount = 0;
  let uniqueToA = 0;
  let uniqueToB = 0;
  for (const id of eventsA) {
    if (eventsB.has(id)) overlapCount += 1;
    else uniqueToA += 1;
  }
  for (const id of eventsB) {
    if (!eventsA.has(id)) uniqueToB += 1;
  }

  // Need a common structural base to call it the same observation.
  if (overlapCount < 1) return false;

  // Both sides carrying their own distinct evidence = two independent
  // observations (e.g. two separate mutations that merely share a precondition
  // anchor). Never collapse those.
  if (uniqueToA > 0 && uniqueToB > 0) return false;

  // One signal's evidence is contained in the other: same observation, keep the
  // richer superset.
  return true;
}

function mergeObservation(keep: DiagnosticSignal, other: DiagnosticSignal): DiagnosticSignal {
  // The merged signal's core semantics come from the stronger publication/
  // evidence tier: a confirmable mechanical/verifiable signal must never be
  // demoted into a lexical lead just because the lead cites one extra event.
  // Within the same tier, the richer-evidence signal is kept as the base. Refs,
  // related events and causal refs are always unioned.
  const base = pickMergeBase(keep, other);
  const folded = base === keep ? other : keep;
  return {
    ...base,
    evidenceRefs: dedupeEvidenceRefs([...base.evidenceRefs, ...folded.evidenceRefs]),
    relatedEventIds: [...new Set([...base.relatedEventIds, ...folded.relatedEventIds])],
    causality: {
      ...base.causality,
      causedBy: [...new Set([...base.causality.causedBy, ...folded.causality.causedBy])],
    },
  };
}

/**
 * Rank the publication/evidence tier a signal can publish at. A confirmable
 * predicate (`mechanical_predicate` / `verifiable_predicate`) outranks a
 * `lexical_lead`; two signals of the same tier are tied and broken by evidence
 * richness. This ordering is the only tie-break: merging never PROMOTES a pure
 * lead into a confirmable tier.
 */
function evidenceTierRank(kind: EvidenceKind): number {
  switch (kind) {
    case 'verifiable_predicate':
    case 'mechanical_predicate':
      return 2;
    case 'lexical_lead':
      return 1;
    default:
      return 0;
  }
}

function pickMergeBase(a: DiagnosticSignal, b: DiagnosticSignal): DiagnosticSignal {
  const tierA = evidenceTierRank(a.evidenceKind);
  const tierB = evidenceTierRank(b.evidenceKind);
  if (tierA !== tierB) return tierA > tierB ? a : b;
  return a.evidenceRefs.length >= b.evidenceRefs.length ? a : b;
}

function evidenceEventIds(signal: DiagnosticSignal): Set<string> {
  return new Set(
    signal.evidenceRefs
      .map((ref: DiagnosticEvidenceRef) => ref.eventId)
      .filter((id): id is string => Boolean(id)),
  );
}
