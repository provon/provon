import { describe, expect, it } from 'vitest';

import type { EvidenceFact, TrajectoryMessageContext } from './schema.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../trajectory/model.js';
import { compressTrajectoryForReview } from './trajectory-context.js';
import { reviewView } from '../__fixtures__/review-view.js';
import {
  diagnosticTrajectoryFixture,
  diagnosticEventFixture,
} from '../__fixtures__/diagnostic-trajectory.js';

function node(
  index: number,
  content: string,
  kind: DiagnosticTrajectoryEvent['kind'] = 'assistant_message',
): DiagnosticTrajectoryEvent {
  return diagnosticEventFixture({
    eventId: `event-${index}`,
    kind,
    title: `message ${index}`,
    content,
    sequence: index,
    status: 'ok',
    role: kind === 'assistant_message' ? 'assistant' : null,
    source: 'message',
  });
}

function projection(events: DiagnosticTrajectoryEvent[]): DiagnosticTrajectory {
  return diagnosticTrajectoryFixture(events, {
    conversationId: 'conversation-1',
    goalEventIndex: events.length === 0 ? null : 0,
    finalAnswerEventIndex: events.length === 0 ? null : events.length - 1,
  });
}

const signal = {
  signalId: 'signal-1',
  kind: 'claim_evidence_gap_observed',
  observationType: 'unsupported-claim',
  directFactRefs: ['event-5'],
  claimText: 'DECISIVE_MATCH_TOKEN proves completion',
} as const;

function fact(index: number): EvidenceFact {
  return {
    factId: `opaque-fact-${index}`,
    kind: 'assistant_message',
    polarity: 'supporting',
    evidenceRole: 'claim',
    title: `message ${index}`,
    content: null,
    sequence: index,
    sourceEventId: `event-${index}`,
    evidenceRefs: [{ eventId: `event-${index}` }],
  };
}

function messages(
  result: ReturnType<typeof compressTrajectoryForReview>,
): TrajectoryMessageContext[] {
  return result.items.filter((item): item is TrajectoryMessageContext => item.type === 'message');
}

describe('compressTrajectoryForReview', () => {
  it('keeps an ordered trajectory skeleton while giving evidence-near messages more content', () => {
    const nodes = Array.from({ length: 12 }, (_, index) =>
      node(index, `${index}: ${'x'.repeat(900)}`),
    );
    const result = compressTrajectoryForReview(projection(nodes), [reviewView(signal)], [fact(5)], {
      contentBudget: 2_400,
    });

    expect(result.originalMessageCount).toBe(12);
    expect(result.segmentCount).toBeGreaterThan(0);
    expect(result.items[0]!.type).toBe('message'); // user-goal boundary
    expect(result.items.at(-1)!.type).toBe('message'); // final-answer boundary
    expect(result.contentChars).toBeLessThanOrEqual(2_400);

    const bySequence = new Map(messages(result).map((item) => [item.sequence, item]));
    expect(bySequence.get(5)!.factId).toBe('opaque-fact-5');
    expect(bySequence.get(5)!.content!.length).toBeGreaterThan(bySequence.get(4)!.content!.length);
  });

  it('preserves head, tail and a signal-matching middle excerpt for a long message', () => {
    const long = `HEAD:${'a'.repeat(1_500)} DECISIVE_MATCH_TOKEN ${'z'.repeat(1_500)}:TAIL`;
    const nodes = Array.from({ length: 7 }, (_, index) =>
      node(index, index === 5 ? long : `short-${index}`),
    );
    const result = compressTrajectoryForReview(projection(nodes), [reviewView(signal)], [fact(5)], {
      contentBudget: 2_000,
    });
    const evidence = messages(result).find((item) => item.factId === 'opaque-fact-5')!;

    expect(evidence.truncated).toBe(true);
    expect(evidence.content!.length).toBeLessThanOrEqual(1_200);
    expect(evidence.content).toContain('HEAD:');
    expect(evidence.content).toContain(':TAIL');
    expect(evidence.content).toContain('DECISIVE_MATCH_TOKEN');
    expect(evidence.omittedChars).toBeGreaterThan(0);
  });

  it('keeps an explicit negative outcome visible even when it is not an admissible fact', () => {
    const nodes = Array.from({ length: 12 }, (_, index) =>
      node(
        index,
        index === 2 ? 'Error 404: file not found: /workspace/report.pdf' : `message-${index}`,
      ),
    );
    const result = compressTrajectoryForReview(projection(nodes), [reviewView(signal)], [fact(8)], {
      contentBudget: 2_000,
    });
    const negative = messages(result).find((item) => item.sequence === 2);
    expect(negative?.content).toContain('file not found');
    expect(negative?.factId).toBeUndefined();
  });

  it('collapses repeated distant messages without imposing a maximum message count', () => {
    const nodes = Array.from({ length: 40 }, (_, index) => node(index, `message-${index}`));
    const result = compressTrajectoryForReview(
      projection(nodes),
      [reviewView(signal)],
      [fact(20)],
      {
        contentBudget: 3_000,
      },
    );

    expect(result.originalMessageCount).toBe(40);
    expect(result.items.some((item) => item.type === 'segment' && item.messageCount > 1)).toBe(
      true,
    );
    expect(messages(result).some((item) => item.factId === 'opaque-fact-20')).toBe(true);
  });
});
