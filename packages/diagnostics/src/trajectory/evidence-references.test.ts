import { describe, expect, it } from 'vitest';

import type {
  DiagnosticEvidenceRef,
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
} from '../trajectory/model.js';
import {
  compareAnchorCandidates,
  eventBodyLength,
  eventInformationScore,
  eventIsConclusive,
  selectAnchor,
  evidenceRefStableKey,
  eventForRef,
  findEventByEventId,
  findEventBySequence,
  orderPublishedEvidence,
  representativeEvent,
} from '../trajectory/evidence-references.js';

/** Build a minimal DiagnosticTrajectoryEvent for pure-anchor-selection tests. */
function ev(overrides: Partial<DiagnosticTrajectoryEvent> = {}): DiagnosticTrajectoryEvent {
  return {
    eventId: overrides.eventId ?? 'evt',
    kind: 'tool_call',
    title: overrides.title ?? '',
    content: overrides.content ?? null,
    sequence: overrides.sequence ?? 0,
    status: overrides.status ?? 'ok',
    role: null,
    participantId: null,
    participantName: null,
    participantRole: null,
    toolName: overrides.toolName ?? null,
    spanType: 'execute_tool',
    operationName: null,
    toolInteractionKind: overrides.toolInteractionKind ?? 'call',
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    traceId: null,
    spanId: null,
    parentSpanId: null,
    invocationId: null,
    stepIndex: null,
    source: 'derived',
    inputPreview: overrides.inputPreview ?? null,
    outputPreview: overrides.outputPreview ?? null,
    inputTokens: null,
    isGoal: false,
    isFinalAnswer: false,
    isNegativeResult: overrides.isNegativeResult ?? false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [],
    metadata: {},
    ...overrides,
  } as DiagnosticTrajectoryEvent;
}

describe('evidence-node-refs anchor selection', () => {
  it('selectAnchor returns null for an empty pool', () => {
    expect(selectAnchor([])).toBeNull();
  });

  it('prefers a conclusive (error / negative) event over a longer neutral one', () => {
    const longNeutral = ev({ eventId: 'neutral', outputPreview: 'x'.repeat(500), sequence: 1 });
    const failed = ev({ eventId: 'failed', status: 'error', outputPreview: 'tiny', sequence: 2 });
    expect(selectAnchor([longNeutral, failed])?.eventId).toBe('failed');
    expect(eventIsConclusive(failed)).toBe(true);
    expect(eventIsConclusive(longNeutral)).toBe(false);
  });

  it('treats isNegativeResult and kind=error as conclusive', () => {
    expect(eventIsConclusive(ev({ isNegativeResult: true }))).toBe(true);
    expect(eventIsConclusive(ev({ kind: 'error' }))).toBe(true);
  });

  it('ranks neutral events by the longest whitespace-deduped body', () => {
    const short = ev({ eventId: 'short', outputPreview: 'short', sequence: 1 });
    const long = ev({ eventId: 'long', outputPreview: 'a bit more content here', sequence: 2 });
    expect(eventBodyLength(long)).toBeGreaterThan(eventBodyLength(short));
    expect(selectAnchor([short, long])?.eventId).toBe('long');
  });

  it('collapses runs of whitespace before measuring body length', () => {
    const padded = ev({ outputPreview: 'some   spaced   out   content' });
    const compact = ev({ outputPreview: 'some spaced out content' });
    expect(eventBodyLength(padded)).toBe(eventBodyLength(compact));
  });

  it('ties break to the earlier sequence', () => {
    const earlier = ev({ eventId: 'earlier', outputPreview: 'same length', sequence: 5 });
    const later = ev({ eventId: 'later', outputPreview: 'same length', sequence: 9 });
    expect(eventInformationScore(earlier)).toBe(eventInformationScore(later));
    expect(compareAnchorCandidates(earlier, later)).toBeLessThan(0);
    expect(selectAnchor([later, earlier])?.eventId).toBe('earlier');
  });
});

/** Build a minimal DiagnosticTrajectory over the given events. */
function traj(events: DiagnosticTrajectoryEvent[]): DiagnosticTrajectory {
  return {
    version: 'diagnostic-trajectory-v1',
    conversationId: 'conv-test',
    traceIds: ['trace-test'],
    startedAt: 0,
    finishedAt: 1,
    stepCount: events.length,
    inputTokens: 0,
    goal: null,
    finalAnswer: null,
    answerKind: 'none',
    terminalState: 'unknown',
    completionMode: 'unknown',
    authoritativeRunEnded: false,
    goalEventIndex: null,
    finalAnswerEventIndex: null,
    terminalTailEventIndex: null,
    terminalTailText: null,
    terminalArtifactEventIndex: null,
    terminalArtifactText: null,
    events,
    coverage: {
      messageCount: 0,
      sampledStepCount: events.length,
      totalStepCount: events.length,
      omittedStepCount: 0,
      omittedSegments: [],
      risk: 'unknown',
    },
    metadata: {},
  };
}

function ref(eventId: string): DiagnosticEvidenceRef {
  return { eventId, traceId: null, spanId: null, stepIndex: null, source: 'span' };
}

describe('unified event-id resolution', () => {
  it('findEventByEventId / findEventBySequence resolve and miss cleanly', () => {
    const events = [ev({ eventId: 'a', sequence: 0 }), ev({ eventId: 'b', sequence: 3 })];
    const trajectory = traj(events);
    expect(findEventByEventId(trajectory, 'b')?.eventId).toBe('b');
    expect(findEventByEventId(trajectory, 'missing')).toBeNull();
    expect(findEventBySequence(trajectory, 3)?.eventId).toBe('b');
  });

  it('eventForRef falls back eventId → spanId → stepIndex (recovery chain)', () => {
    const events = [
      ev({ eventId: 'a', spanId: 'span-a', sequence: 0 }),
      ev({ eventId: 'b', spanId: 'span-b', sequence: 2 }),
    ];
    const trajectory = traj(events);
    expect(
      eventForRef(
        { eventId: null, traceId: null, spanId: 'span-b', stepIndex: null, source: 'span' },
        trajectory,
      )?.eventId,
    ).toBe('b');
    expect(
      eventForRef(
        { eventId: null, traceId: null, spanId: null, stepIndex: 0, source: 'derived' },
        trajectory,
      )?.eventId,
    ).toBe('a');
  });

  it('evidenceRefStableKey prefers eventId, then spanId, then step', () => {
    expect(
      evidenceRefStableKey({
        eventId: 'e',
        traceId: null,
        spanId: 's',
        stepIndex: 0,
        source: 'span',
      }),
    ).toBe('event:e');
    expect(
      evidenceRefStableKey({
        eventId: null,
        traceId: null,
        spanId: 's',
        stepIndex: 0,
        source: 'span',
      }),
    ).toBe('span:s');
    expect(
      evidenceRefStableKey({
        eventId: null,
        traceId: null,
        spanId: null,
        stepIndex: 4,
        source: 'derived',
      }),
    ).toBe('step:4');
  });
});

describe('published evidence ordering', () => {
  it('orders direct failure → trigger action → terminal declaration (positive)', () => {
    const terminal = ev({
      eventId: 'final',
      sequence: 2,
      isFinalAnswer: true,
      kind: 'assistant_message',
    });
    const action = ev({ eventId: 'call', sequence: 1, kind: 'tool_call' });
    const failure = ev({ eventId: 'fail', sequence: 0, kind: 'tool_result', status: 'error' });
    const trajectory = traj([terminal, action, failure]);
    const ordered = orderPublishedEvidence([ref('final'), ref('call'), ref('fail')], trajectory);
    expect(ordered.map((r) => r.eventId)).toEqual(['fail', 'call', 'final']);
  });

  it('keeps a conclusive negative result ahead of a longer neutral one (near-negative)', () => {
    const neutral = ev({
      eventId: 'neutral',
      sequence: 0,
      kind: 'tool_result',
      outputPreview: 'x'.repeat(500),
    });
    const failure = ev({
      eventId: 'fail',
      sequence: 1,
      kind: 'tool_result',
      isNegativeResult: true,
    });
    const trajectory = traj([neutral, failure]);
    expect(
      orderPublishedEvidence([ref('neutral'), ref('fail')], trajectory).map((r) => r.eventId),
    ).toEqual(['fail', 'neutral']);
  });

  it('ties within a tier break to the earlier sequence, then a stable key (recovery / determinism)', () => {
    const a = ev({ eventId: 'a', sequence: 1, kind: 'tool_result' });
    const b = ev({ eventId: 'b', sequence: 0, kind: 'tool_result' });
    const trajectory = traj([a, b]);
    expect(orderPublishedEvidence([ref('a'), ref('b')], trajectory).map((r) => r.eventId)).toEqual([
      'b',
      'a',
    ]);
    // Reversed input yields the same deterministic order.
    expect(orderPublishedEvidence([ref('b'), ref('a')], trajectory).map((r) => r.eventId)).toEqual([
      'b',
      'a',
    ]);
  });

  it('does not mutate the input ref list', () => {
    const failure = ev({ eventId: 'fail', sequence: 0, status: 'error' });
    const terminal = ev({ eventId: 'final', sequence: 1, isFinalAnswer: true });
    const input = [ref('final'), ref('fail')];
    const trajectory = traj([failure, terminal]);
    orderPublishedEvidence(input, trajectory);
    expect(input.map((r) => r.eventId)).toEqual(['final', 'fail']);
  });
});

describe('representativeEvent', () => {
  it('returns null for an empty cluster', () => {
    expect(representativeEvent([])).toBeNull();
  });

  it('picks the single member', () => {
    const only = ev({ eventId: 'only' });
    expect(representativeEvent([only])?.eventId).toBe('only');
  });

  it('picks the internal turn carrying the failure, not a boundary repeat', () => {
    const head = ev({ eventId: 'assistant_3', outputPreview: 'retry', sequence: 3 });
    const failed = ev({
      eventId: 'assistant_10',
      status: 'error',
      outputPreview: 'boom',
      sequence: 10,
    });
    const mid = ev({ eventId: 'assistant_20', outputPreview: 'retry', sequence: 20 });
    const tail = ev({ eventId: 'assistant_46', outputPreview: 'retry', sequence: 46 });
    expect(representativeEvent([head, failed, mid, tail])?.eventId).toBe('assistant_10');
  });

  it('when all repeats are equally thin, prefers an interior turn over head/tail', () => {
    const head = ev({ eventId: 'head', outputPreview: 'same', sequence: 3 });
    const inner = ev({ eventId: 'inner', outputPreview: 'same', sequence: 10 });
    const inner2 = ev({ eventId: 'inner2', outputPreview: 'same', sequence: 20 });
    const tail = ev({ eventId: 'tail', outputPreview: 'same', sequence: 46 });
    const chosen = representativeEvent([head, inner, inner2, tail]);
    expect(chosen?.eventId).not.toBe('head');
    expect(chosen?.eventId).not.toBe('tail');
  });

  it('picks the longest deduped body among neutral repeats', () => {
    const head = ev({ eventId: 'head', outputPreview: 'retry', sequence: 3 });
    const rich = ev({
      eventId: 'assistant_34',
      outputPreview: 'the full error dump plus the root cause and the failing assertion here',
      sequence: 34,
    });
    const tail = ev({ eventId: 'tail', outputPreview: 'retry', sequence: 46 });
    expect(representativeEvent([head, rich, tail])?.eventId).toBe('assistant_34');
  });
});
