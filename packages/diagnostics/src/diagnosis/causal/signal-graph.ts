import type { CategoryCausalRole } from '../../taxonomy/finding-types.js';
import type { DiagnosticSignal } from '../../signals/types.js';

export interface CausalGraph {
  /** signal id -> ids of signals it directly causes */
  edges: Map<string, Set<string>>;
}

interface ReachabilityEntry {
  rootId: string;
  depth: number;
}

const DEFAULT_SUPPRESSION_DEPTH = 3;

export interface CausalInferenceOptions {
  /** When true, infer edges between signals based on causal role and common evidence. */
  autoInfer: boolean;
  /** Maximum sequence distance for inferred edges. */
  maxInferredDistance: number;
  /** Lookup function for a type's causal role; required when autoInfer is true. */
  causalRoleFor?: (type: string) => CategoryCausalRole | undefined;
}

export const DEFAULT_CAUSAL_INFERENCE_OPTIONS: CausalInferenceOptions = {
  autoInfer: true,
  maxInferredDistance: 12,
};

/**
 * Build a directed causal graph from signals.
 *
 * For every signal `b` where `b.causality.causedBy.includes(a.id)`, an edge
 * `a -> b` is added. Self-loops and references to ids not present in `signals` are ignored.
 *
 * When `familyFor` is provided and `options.autoInfer` is true, additional edges
 * are inferred from root-cause families to symptom families when signals share
 * evidence events and are close in sequence. Inferred edges never override
 * explicit `causedBy` edges.
 */
export function buildCausalGraph(
  signals: readonly DiagnosticSignal[],
  options: CausalInferenceOptions = DEFAULT_CAUSAL_INFERENCE_OPTIONS,
): CausalGraph {
  const edges = new Map<string, Set<string>>();
  const signalIds = new Set(signals.map((signal) => signal.id));

  for (const signal of signals) {
    if (!edges.has(signal.id)) {
      edges.set(signal.id, new Set());
    }
  }

  // Explicit edges from detectors.
  for (const signal of signals) {
    for (const causeId of signal.causality.causedBy) {
      if (causeId === signal.id) continue;
      if (!signalIds.has(causeId)) continue;

      const outgoing = edges.get(causeId);
      if (outgoing) {
        outgoing.add(signal.id);
      }
    }
  }

  // Inferred edges from causal-role precedence + common evidence.
  if (options.autoInfer && options.causalRoleFor) {
    const inferred = inferCausalEdges(signals, options.maxInferredDistance, options.causalRoleFor);
    for (const [sourceId, targets] of inferred.entries()) {
      const explicitTargets = edges.get(sourceId) ?? new Set();
      for (const target of targets) {
        explicitTargets.add(target);
      }
      edges.set(sourceId, explicitTargets);
    }
  }

  return { edges };
}

function inferCausalEdges(
  signals: readonly DiagnosticSignal[],
  maxDistance: number,
  causalRoleFor: (type: string) => CategoryCausalRole | undefined,
): Map<string, Set<string>> {
  const inferred = new Map<string, Set<string>>();

  for (const source of signals) {
    if (causalRoleFor(source.categoryKey) !== 'root') continue;

    for (const target of signals) {
      if (source.id === target.id) continue;
      if (causalRoleFor(target.categoryKey) !== 'symptom') continue;

      if (!signalsShareEvidence(source, target)) continue;
      if (!sequencePrecedes(source, target, maxDistance)) continue;

      const outgoing = inferred.get(source.id) ?? new Set();
      outgoing.add(target.id);
      inferred.set(source.id, outgoing);
    }
  }

  return inferred;
}

function signalsShareEvidence(a: DiagnosticSignal, b: DiagnosticSignal): boolean {
  const aEventIds = new Set(a.evidenceRefs.map((ref) => ref.eventId).filter(Boolean));
  if (aEventIds.size === 0) return false;
  for (const ref of b.evidenceRefs) {
    if (ref.eventId && aEventIds.has(ref.eventId)) return true;
  }
  return false;
}

function sequencePrecedes(a: DiagnosticSignal, b: DiagnosticSignal, maxDistance: number): boolean {
  const aSeq = a.anchor?.stepIndex ?? Number.MAX_SAFE_INTEGER;
  const bSeq = b.anchor?.stepIndex ?? Number.MAX_SAFE_INTEGER;
  if (aSeq >= bSeq) return false;
  return bSeq - aSeq <= maxDistance;
}

/**
 * Return signals that have no incoming edges from other signals in the set.
 *
 * A root cause is a signal that nothing else in the supplied set causes.
 */
export function rootCauses(
  signals: readonly DiagnosticSignal[],
  options: CausalInferenceOptions = DEFAULT_CAUSAL_INFERENCE_OPTIONS,
): DiagnosticSignal[] {
  const graph = buildCausalGraph(signals, options);

  return signals.filter((signal) => {
    for (const [sourceId, targets] of graph.edges) {
      if (sourceId === signal.id) continue;
      if (targets.has(signal.id)) return false;
    }
    return true;
  });
}

/**
 * Return all signal ids reachable from the given root ids within `maxDepth`
 * edges, including the roots themselves.
 */
export function reachableFrom(
  roots: Iterable<string>,
  graph: CausalGraph,
  maxDepth: number = DEFAULT_SUPPRESSION_DEPTH,
): Set<string> {
  return new Set(buildReachability(new Set(roots), graph, maxDepth).keys());
}

function buildReachability(
  rootIds: Set<string>,
  graph: CausalGraph,
  maxDepth: number,
): Map<string, ReachabilityEntry> {
  const reachability = new Map<string, ReachabilityEntry>();

  for (const rootId of rootIds) {
    const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) continue;
      const { id, depth } = current;

      if (depth > maxDepth) continue;
      if (visited.has(id)) continue;
      visited.add(id);

      if (!reachability.has(id)) {
        reachability.set(id, { rootId, depth });
      }

      const outgoing = graph.edges.get(id);
      if (outgoing) {
        for (const target of outgoing) {
          queue.push({ id: target, depth: depth + 1 });
        }
      }
    }
  }

  return reachability;
}
