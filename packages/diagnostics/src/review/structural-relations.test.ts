import { describe, expect, it } from 'vitest';
import type { ReviewContextBuildResult } from './context-builder.js';
import { buildStructuralRelations } from './structural-relations.js';

function context(): ReviewContextBuildResult {
  return {
    facts: [
      {
        factId: 'fact:0',
        kind: 'tool_result',
        polarity: 'supporting',
        evidenceRole: 'result',
        title: null,
        content: null,
        sequence: 1,
        sourceEventId: 'event-0',
        evidenceRefs: [],
      },
      {
        factId: 'fact:1',
        kind: 'assistant_message',
        polarity: 'supporting',
        evidenceRole: 'claim',
        title: null,
        content: null,
        sequence: 3,
        sourceEventId: 'event-1',
        evidenceRefs: [],
      },
    ],
    taskCriteria: {
      goal: null,
      userIntentHistory: [],
      explicitConstraints: [],
      requiredOutcomes: [],
      requiredActions: [],
      completionMode: 'unknown',
      runEnded: true,
      coverageComplete: true,
    },
    trajectoryContext: {
      originalMessageCount: 0,
      detailedMessageCount: 0,
      segmentCount: 0,
      contentChars: 0,
      truncatedMessageCount: 0,
      items: [],
    },
    factIdsBySignal: new Map([
      ['a', ['fact:0']],
      ['b', ['fact:0', 'fact:1']],
    ]),
    evidenceLinks: [],
  };
}

describe('review structural relations', () => {
  it('records common facts and temporal order without causal labels', () => {
    const relations = buildStructuralRelations([{ signalId: 'a' }, { signalId: 'b' }], context());

    expect(relations).toContainEqual({
      type: 'shares_fact',
      signalIds: ['a', 'b'],
      factId: 'fact:0',
    });
    expect(relations.every((relation) => relation.type !== ('causes' as never))).toBe(true);
  });
});
