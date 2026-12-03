import { describe, expect, it } from 'vitest';
import { BUILTIN_LEXICON_TABLES, compileLexicon } from '../lexicon/index.js';
import { assessRecovery } from './recovery.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from './model.js';

const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);

function node(partial: Partial<DiagnosticTrajectoryEvent>): DiagnosticTrajectoryEvent {
  return {
    kind: 'tool_result',
    sequence: 0,
    title: null,
    toolName: null,
    content: '',
    evidenceRefs: [],
    ...partial,
  } as unknown as DiagnosticTrajectoryEvent;
}

function trajectory(events: DiagnosticTrajectoryEvent[]): DiagnosticTrajectory {
  return { events, conversationId: 'c' } as unknown as DiagnosticTrajectory;
}

describe('assessRecovery', () => {
  it('recognizes a same-tool retry that returns a payload when status is unknown', () => {
    const error = node({
      toolName: 'book_reservation',
      sequence: 1,
      content: 'Error: payment amount does not add up',
      evidenceRefs: [{ eventId: 'tool_1' }],
    });
    const retry = node({
      toolName: 'book_reservation',
      sequence: 3,
      content: 'Tool result {"reservation_id":"HATHAT"}',
      evidenceRefs: [{ eventId: 'tool_3' }],
    });
    const result = assessRecovery(error, { trajectory: trajectory([error, retry]), lexicon });
    expect(result.recovered).toBe(true);
    expect(result.recoveryType).toBe('same_tool_retry');
  });

  it('does not treat an unrelated later success as recovery', () => {
    const error = node({
      toolName: 'book_reservation',
      sequence: 1,
      content: 'Error: payment amount does not add up, total 375 but paid 299',
      evidenceRefs: [{ eventId: 'tool_1' }],
    });
    const unrelated = node({
      toolName: 'get_weather',
      sequence: 3,
      content: 'Tool result {"weather":"sunny"}',
      evidenceRefs: [{ eventId: 'tool_3' }],
    });
    expect(
      assessRecovery(error, { trajectory: trajectory([error, unrelated]), lexicon }).recovered,
    ).toBe(false);
  });

  it('without a lexicon only an explicit ok status recovers', () => {
    const error = node({
      toolName: 't',
      sequence: 1,
      content: 'Error: x',
      evidenceRefs: [{ eventId: 'a' }],
    });
    const retry = node({
      toolName: 't',
      sequence: 2,
      content: '{"id":1}',
      evidenceRefs: [{ eventId: 'b' }],
    });
    expect(assessRecovery(error, { trajectory: trajectory([error, retry]) }).recovered).toBe(false);
  });
});
