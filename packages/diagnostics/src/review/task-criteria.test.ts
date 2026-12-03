import { describe, expect, it } from 'vitest';
import {
  diagnosticEventFixture,
  diagnosticTrajectoryFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import type { EvidenceFact } from './schema.js';
import { buildTaskCriteria } from './task-criteria.js';

function fact(index: number, sourceEventId: string): EvidenceFact {
  return {
    factId: `opaque-fact-${sourceEventId}`,
    kind: 'user_message',
    polarity: 'neutral',
    evidenceRole: 'boundary',
    title: '',
    content: null,
    sequence: index,
    sourceEventId,
    evidenceRefs: [],
  };
}

describe('review task criteria', () => {
  it('preserves goal, ordered user intent, constraints, and coverage state', () => {
    const trajectory = diagnosticTrajectoryFixture(
      [
        diagnosticEventFixture({
          eventId: 'goal',
          kind: 'user_message',
          content: 'Create report',
          sequence: 1,
          isGoal: true,
        }),
        diagnosticEventFixture({
          eventId: 'constraint',
          kind: 'constraint',
          content: 'Do not publish',
          sequence: 2,
        }),
        diagnosticEventFixture({
          eventId: 'revision',
          kind: 'user_message',
          content: 'Use the latest data',
          sequence: 3,
        }),
      ],
      { goalEventIndex: 0 },
    );

    const criteria = buildTaskCriteria(trajectory, [
      fact(0, 'goal'),
      fact(1, 'constraint'),
      fact(2, 'revision'),
    ]);

    expect(criteria.goal).toBe('Create report');
    expect(criteria.userIntentHistory.map((item) => item.statement)).toEqual([
      'Create report',
      'Use the latest data',
    ]);
    expect(criteria.explicitConstraints[0]?.statement).toBe('Do not publish');
    expect(criteria.requiredOutcomes[0]?.sourceFactIds).toEqual(['opaque-fact-goal']);
    expect(criteria.coverageComplete).toBe(true);
  });
});
