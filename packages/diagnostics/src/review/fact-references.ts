import type { DiagnosticEvidenceRef, DiagnosticTrajectory } from '../trajectory/model.js';
import { findEventByEventId } from '../trajectory/evidence-references.js';
import type { EvidenceFact } from './schema.js';

/** Resolve an opaque review fact id to its source trajectory event's evidence refs. */
export function refsForFactId(
  factId: string,
  facts: readonly EvidenceFact[],
  trajectory: DiagnosticTrajectory,
): DiagnosticEvidenceRef[] {
  const fact = facts.find((candidate) => candidate.factId === factId);
  if (!fact) return [];
  return findEventByEventId(trajectory, fact.sourceEventId)?.evidenceRefs ?? [];
}
