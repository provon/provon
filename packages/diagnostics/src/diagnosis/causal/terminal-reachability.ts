import type { DiagnosticSignal } from '../../signals/types.js';

/**
 * Compute the set of signal ids that have established terminal impact through an
 * EXPLICIT structural causal chain.
 *
 * A signal counts as reaching the terminal / final-answer event when either:
 *
 *  - it directly anchors the terminal event itself — its own `evidenceRefs` cite
 *    `finalAnswerEventId`; or
 *  - it is an explicit causal ancestor of such a directly-anchoring signal —
 *    i.e. following only detector-declared `causality.causedBy` edges *forward*
 *    from the signal reaches a signal whose evidence touches the terminal event.
 *    This is the "root cause that does not itself quote the answer but whose
 *    problem propagated into a symptom that does" case.
 *
 * Only explicit `causedBy` edges are honored. Proximity / family-inferred edges
 * are deliberately excluded: recognizing terminal impact from an *inferred*
 * chain would re-introduce the false positives this gate exists to prevent. On
 * a completed-clean conversation there are no explicit chains, so the returned
 * set is exactly the directly-anchoring signals and nothing that does not touch
 * the terminal answer is promoted.
 */
export function computeTerminalReachableSignalIds(
  signals: readonly DiagnosticSignal[],
  finalAnswerEventId: string | null,
): ReadonlySet<string> {
  const reachable = new Set<string>();
  if (!finalAnswerEventId || signals.length === 0) return reachable;

  // Terminal-anchoring signals: evidence directly cites the final-answer event.
  const anchors: DiagnosticSignal[] = [];
  const knownIds = new Set<string>();
  for (const signal of signals) {
    knownIds.add(signal.id);
    if (signal.evidenceRefs.some((ref) => ref.eventId === finalAnswerEventId)) {
      reachable.add(signal.id);
      anchors.push(signal);
    }
  }
  if (anchors.length === 0) return reachable;

  // Reverse adjacency: for each signal, the ids that explicitly *cause* it.
  // `signal.causality.causedBy` lists the causes of `signal`, so the edge runs
  // cause -> signal; walking it backwards from an anchor collects its ancestors.
  const predecessors = new Map<string, string[]>();
  for (const signal of signals) {
    for (const causeId of signal.causality.causedBy) {
      if (causeId === signal.id) continue;
      if (!knownIds.has(causeId)) continue;
      const list = predecessors.get(signal.id) ?? [];
      list.push(causeId);
      predecessors.set(signal.id, list);
    }
  }

  // Reverse BFS from the anchors: collect every explicit causal ancestor.
  const queue = anchors.map((anchor) => anchor.id);
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const parentId of predecessors.get(current) ?? []) {
      if (reachable.has(parentId)) continue;
      reachable.add(parentId);
      queue.push(parentId);
    }
  }

  return reachable;
}
