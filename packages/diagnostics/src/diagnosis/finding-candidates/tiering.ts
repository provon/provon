import type { EvaluatedSignal } from '../../signals/types.js';
import { severityRank } from '../../findings/severity.js';
import { isConfirmed } from '../signal-decision.js';

/**
 * Assign an independent display rank to confirmed findings (0 = highest) without
 * dropping any of them. This is pure presentation ordering; it never affects
 * publication, scoring, causal grouping, or the authoritative signal status.
 * Leads are ranked -1 and ordered by the projection layer.
 */
export function assignFindingCandidateTiers(
  assessments: EvaluatedSignal[],
  limit: number,
  protectedSignalId?: string | null,
): void {
  const confirmed = assessments.filter(isConfirmed);
  const standalone = confirmed.filter((assessment) => assessment.observationRole !== 'symptom');
  const rankOf = (assessment: EvaluatedSignal): number =>
    severityRank(assessment.signal.severity) * 1000 + assessment.signal.score;

  const groups = new Map<string, EvaluatedSignal[]>();
  for (const assessment of standalone) {
    const key = presentationDiversityKey(assessment);
    const list = groups.get(key) ?? [];
    list.push(assessment);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    list.sort((left, right) => rankOf(right) - rankOf(left));
  }
  const orderedKeys = [...groups.keys()].sort(
    (left, right) => rankOf(groups.get(right)![0]!) - rankOf(groups.get(left)![0]!),
  );

  // Walk the diversity groups round-robin up to `limit`, assigning ascending
  // display ranks so the promoted list is diverse rather than one category deep.
  const rankBySignalId = new Map<string, number>();
  let promoted = 0;
  if (protectedSignalId) {
    const reserved = standalone.find((assessment) => assessment.signal.id === protectedSignalId);
    if (reserved) {
      rankBySignalId.set(protectedSignalId, promoted);
      promoted += 1;
    }
  }
  let depth = 0;
  while (promoted < Math.max(0, limit)) {
    let progressed = false;
    for (const key of orderedKeys) {
      const list = groups.get(key)!;
      if (depth >= list.length) continue;
      const signalId = list[depth]!.signal.id;
      if (rankBySignalId.has(signalId)) {
        progressed = true;
        continue;
      }
      rankBySignalId.set(signalId, promoted);
      progressed = true;
      promoted += 1;
      if (promoted >= limit) break;
    }
    if (!progressed) break;
    depth += 1;
  }

  // Anything not promoted into the top `limit` gets a rank past the cap, still
  // deterministic by severity/score. Symptoms inherit their root's rank.
  const rankedStandalone = [...standalone].sort((a, b) => rankOf(b) - rankOf(a));
  let overflow = Math.max(limit, promoted);
  for (const assessment of rankedStandalone) {
    if (!rankBySignalId.has(assessment.signal.id))
      rankBySignalId.set(assessment.signal.id, overflow++);
  }

  for (const assessment of confirmed) {
    if (assessment.observationRole === 'symptom' && assessment.rootSignalId) {
      const rootRank = rankBySignalId.get(assessment.rootSignalId);
      assessment.signal.metadata.displayRank =
        rootRank ?? rankBySignalId.get(assessment.signal.id) ?? -1;
      continue;
    }
    assessment.signal.metadata.displayRank = rankBySignalId.get(assessment.signal.id) ?? -1;
  }
}

function presentationDiversityKey(assessment: EvaluatedSignal): string {
  const signal = assessment.signal;
  const participant =
    signal.observedParticipant ?? (signal.metadata.participantToken as string | undefined) ?? '';
  const object =
    (signal.metadata.taskObject as string | undefined) ??
    (signal.metadata.environmentCapability as string | undefined) ??
    '';
  return `${signal.categoryKey}|${participant}|${object}`;
}
