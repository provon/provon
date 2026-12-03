import type { StructuralRelation } from './schema.js';
import type { ReviewContextBuildResult } from './context-builder.js';

/** Build neutral structural relations; no causal claim is sent to the model. */
export function buildStructuralRelations(
  signals: readonly { signalId: string }[],
  context: ReviewContextBuildResult,
): StructuralRelation[] {
  const factSequence = new Map(context.facts.map((fact) => [fact.factId, fact.sequence]));
  const relations: StructuralRelation[] = [];
  for (let i = 0; i < signals.length; i += 1) {
    for (let j = i + 1; j < signals.length; j += 1) {
      const a = signals[i]!;
      const b = signals[j]!;
      const aFacts = context.factIdsBySignal.get(a.signalId) ?? [];
      const bFacts = context.factIdsBySignal.get(b.signalId) ?? [];
      const commonFact = aFacts.find((factId) => bFacts.includes(factId));
      if (commonFact) {
        relations.push({
          type: 'shares_fact',
          signalIds: [a.signalId, b.signalId],
          factId: commonFact,
        });
      }
      const aEarliest = aFacts
        .map((id) => factSequence.get(id))
        .find((value): value is number => value != null);
      const bEarliest = bFacts
        .map((id) => factSequence.get(id))
        .find((value): value is number => value != null);
      if (aEarliest != null && bEarliest != null) {
        if (aEarliest < bEarliest) {
          relations.push({ type: 'precedes', signalIds: [a.signalId, b.signalId] });
        } else if (bEarliest < aEarliest) {
          relations.push({ type: 'precedes', signalIds: [b.signalId, a.signalId] });
        }
      }
    }
  }
  return relations;
}
