import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { EvidenceFact, TaskCriteria } from './schema.js';

export function buildTaskCriteria(
  trajectory: DiagnosticTrajectory,
  facts: readonly EvidenceFact[],
): TaskCriteria {
  const factIdByEventId = new Map(facts.map((fact) => [fact.sourceEventId, fact.factId] as const));
  const factIdsAt = (index: number | null): string[] => {
    if (index === null) return [];
    const event = trajectory.events[index];
    if (!event) return [];
    const factId = factIdByEventId.get(event.eventId);
    return factId ? [factId] : [];
  };

  const explicitConstraints = trajectory.events.flatMap((event, index) => {
    if (event.kind !== 'constraint') return [];
    const statement = (event.content ?? event.title ?? '').trim();
    if (!statement) return [];
    return [
      {
        id: `criterion:constraint:${index}`,
        statement,
        sourceFactIds: factIdsAt(index),
        source: 'user' as const,
      },
    ];
  });
  const userIntentHistory = trajectory.events.flatMap((event, index) => {
    if (event.kind !== 'user_message') return [];
    const statement = (event.content ?? '').trim();
    const [sourceFactId] = factIdsAt(index);
    if (!statement || !sourceFactId) return [];
    return [{ sequence: event.sequence ?? index, statement, sourceFactId }];
  });
  const goal = trajectory.goal?.trim() || null;
  const requiredOutcomes = goal
    ? [
        {
          id: 'criterion:goal',
          statement: goal,
          sourceFactIds: factIdsAt(trajectory.goalEventIndex),
          source: 'user' as const,
        },
      ]
    : [];

  return {
    goal,
    userIntentHistory,
    explicitConstraints,
    requiredOutcomes,
    requiredActions: [],
    completionMode: trajectory.completionMode,
    runEnded: trajectory.authoritativeRunEnded,
    coverageComplete:
      trajectory.coverage.omittedStepCount === 0 &&
      Object.values(trajectory.coverage.risk).every((value) => value === false),
  };
}
