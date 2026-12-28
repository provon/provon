import { describe, expect, it } from 'vitest';
import { checkEventFixture, checkTrajectoryFixture } from '../__fixtures__/check-trajectory.js';
import type { EvidenceFact } from './schema.js';
import { refsForFactId } from './fact-references.js';

function fact(factId: string, sourceEventId: string): EvidenceFact {
  return {
    factId,
    kind: 'tool_result',
    polarity: 'supporting',
    evidenceRole: 'tool_result',
    title: null,
    content: null,
    sequence: null,
    sourceEventId,
    evidenceRefs: [],
  };
}

describe('review fact references', () => {
  it('resolves an opaque fact id through its stable source event id', () => {
    const first = checkEventFixture({ eventId: 'first' });
    const source = checkEventFixture({
      eventId: 'source',
      evidenceRefs: [
        {
          eventId: 'source',
          traceId: 'trace-1',
          spanId: 'span-source',
          stepIndex: 7,
          source: 'span',
        },
      ],
    });
    const trajectory = checkTrajectoryFixture([first, source]);
    const facts = [fact('fact-opaque', 'source')];

    expect(refsForFactId('fact-opaque', facts, trajectory)).toEqual(source.evidenceRefs);
  });

  it('does not infer an event position from a fact id', () => {
    const source = checkEventFixture({ eventId: 'source' });
    const other = checkEventFixture({ eventId: 'other' });
    const trajectory = checkTrajectoryFixture([other, source]);
    const facts = [fact('fact:0', 'source')];

    expect(refsForFactId('fact:0', facts, trajectory)).toEqual(source.evidenceRefs);
    expect(refsForFactId('missing', facts, trajectory)).toEqual([]);
  });
});
