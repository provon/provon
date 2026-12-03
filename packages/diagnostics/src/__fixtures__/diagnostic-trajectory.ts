import {
  DIAGNOSTIC_TRAJECTORY_VERSION,
  type DiagnosticTrajectory,
  type DiagnosticTrajectoryEvent,
  type DiagnosticTrajectoryEventKind,
  type DiagnosticEvidenceRef,
} from '../trajectory/projection.js';

export function diagnosticTrajectoryFixture(
  events: DiagnosticTrajectoryEvent[],
  overrides: Partial<Omit<DiagnosticTrajectory, 'events' | 'version'>> = {},
): DiagnosticTrajectory {
  const goalEventIndex =
    overrides.goalEventIndex ?? findEventIndex(events, (event) => event.isGoal);
  const finalAnswerEventIndex =
    overrides.finalAnswerEventIndex ?? findLastEventIndex(events, (event) => event.isFinalAnswer);
  const messageCount = events.filter((event) => MESSAGE_KINDS.has(event.kind)).length;
  const normalizedEvents = events.map((event, index) => ({
    ...event,
    isGoal: event.isGoal || index === goalEventIndex,
    isFinalAnswer: event.isFinalAnswer || index === finalAnswerEventIndex,
  }));
  return {
    version: DIAGNOSTIC_TRAJECTORY_VERSION,
    conversationId: 'conv-1',
    traceIds: ['trace-1'],
    startedAt: 0,
    finishedAt: normalizedEvents.length,
    stepCount: normalizedEvents.length,
    inputTokens: 0,
    goal: goalEventIndex === null ? null : (normalizedEvents[goalEventIndex]?.content ?? null),
    finalAnswer:
      finalAnswerEventIndex === null
        ? null
        : (normalizedEvents[finalAnswerEventIndex]?.content ?? null),
    terminalState: 'completed',
    completionMode: 'structured-terminal',
    authoritativeRunEnded: true,
    goalEventIndex,
    finalAnswerEventIndex,
    events: normalizedEvents,
    coverage: {
      messageCount,
      sampledStepCount: normalizedEvents.length,
      totalStepCount: normalizedEvents.length,
      omittedStepCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    metadata: {},
    ...overrides,
  };
}

export function diagnosticEventFixture(
  overrides: Partial<DiagnosticTrajectoryEvent> & { kind?: DiagnosticTrajectoryEventKind } = {},
): DiagnosticTrajectoryEvent {
  const sequence = overrides.sequence ?? 0;
  const eventId = overrides.eventId ?? overrides.evidenceRefs?.[0]?.eventId ?? `event-${sequence}`;
  const kind = overrides.kind ?? 'span';
  const ref =
    overrides.evidenceRefs?.[0] ?? diagnosticEvidenceRefFixture({ eventId, stepIndex: sequence });
  const { eventId: _eventId, kind: _kind, ...rest } = overrides;
  return {
    eventId,
    kind,
    title: '',
    content: null,
    sequence,
    status: 'unknown',
    role: null,
    participantId: null,
    participantName: null,
    participantRole: null,
    toolName: null,
    spanType: null,
    operationName: null,
    toolInteractionKind: null,
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    traceId: ref.traceId,
    spanId: ref.spanId,
    parentSpanId: null,
    invocationId: null,
    stepIndex: ref.stepIndex,
    source: ref.source,
    inputPreview: null,
    outputPreview: null,
    inputTokens: null,
    isGoal: false,
    isFinalAnswer: false,
    isNegativeResult: false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [ref],
    metadata: {},
    ...rest,
  };
}

export function diagnosticEvidenceRefFixture(
  overrides: Partial<DiagnosticEvidenceRef> = {},
): DiagnosticEvidenceRef {
  return {
    eventId: null,
    traceId: null,
    spanId: null,
    stepIndex: null,
    source: 'span',
    ...overrides,
  };
}

const MESSAGE_KINDS: ReadonlySet<DiagnosticTrajectoryEventKind> = new Set([
  'system_message',
  'user_message',
  'assistant_message',
  'tool_message',
]);

function findEventIndex(
  events: readonly DiagnosticTrajectoryEvent[],
  predicate: (event: DiagnosticTrajectoryEvent) => boolean,
): number | null {
  const index = events.findIndex(predicate);
  return index >= 0 ? index : null;
}

function findLastEventIndex(
  events: readonly DiagnosticTrajectoryEvent[],
  predicate: (event: DiagnosticTrajectoryEvent) => boolean,
): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (predicate(events[index]!)) return index;
  }
  return null;
}
