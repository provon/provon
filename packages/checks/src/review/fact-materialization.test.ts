import { describe, expect, it } from 'vitest';
import { checkEventFixture } from '../__fixtures__/check-trajectory.js';
import { materializeEvidenceFact } from './fact-materialization.js';

describe('fact materialization', () => {
  it('derives a stable opaque id from the source event and truncates long content', () => {
    const event = checkEventFixture({
      eventId: 'claim',
      kind: 'assistant_message',
      content: 'x'.repeat(1_200),
      sequence: 9,
      isFinalAnswer: true,
    });
    const fact = materializeEvidenceFact(
      0,
      [event],
      { evidenceRole: 'claim', polarity: 'supporting' },
      500,
    );

    const moved = materializeEvidenceFact(
      1,
      [checkEventFixture({ eventId: 'other' }), event],
      { evidenceRole: 'claim', polarity: 'supporting' },
      500,
    );

    expect(fact.factId).toMatch(/^ckft[a-z0-9]+$/);
    expect(moved.factId).toBe(fact.factId);
    expect(fact.sourceEventId).toBe('claim');
    expect(fact.content!.length).toBeLessThanOrEqual(500);
    expect(fact.content).toContain('[middle omitted]');
  });
});
