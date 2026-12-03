/**
 * Detector-layer input builder: assembles a {@link DetectorInput} (trajectory +
 * production ledger + default environment) from small literal events. It only
 * shapes input; detectors themselves run inside the consuming tests.
 */
import {
  DIAGNOSTIC_TRAJECTORY_VERSION,
  type DiagnosticTrajectory,
  type DiagnosticTrajectoryEvent,
  type DiagnosticEvidenceRef,
} from '../../trajectory/model.js';
import type { DetectorInput } from '../types.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { buildLedger } from '../../facts/ledger.js';

export function makeDetectorInput(trajectory: DiagnosticTrajectory): DetectorInput {
  const env = defaultDetectorEnvironment();
  return {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
  };
}

export function makeConversation(
  finalAnswer: string | null,
  evidence: Array<Partial<DiagnosticTrajectoryEvent> & { content: string }>,
): DiagnosticTrajectory {
  let counter = 0;
  const evidenceEvents = evidence.map((item) => {
    const sequence = item.sequence ?? counter++;
    return makeEvent({
      eventId: item.eventId ?? `event-${sequence}`,
      kind: item.kind ?? 'tool_result',
      title: item.title ?? 'Evidence',
      ...item,
      sequence,
    });
  });
  const finalAnswerEvent = finalAnswer
    ? makeEvent({
        eventId: `event-${counter}`,
        kind: 'assistant_message',
        sequence: Number.MAX_SAFE_INTEGER,
        title: 'Final answer',
        content: finalAnswer,
        role: 'assistant',
        source: 'message',
        isFinalAnswer: true,
      })
    : null;
  const events = finalAnswerEvent ? [...evidenceEvents, finalAnswerEvent] : evidenceEvents;
  return {
    version: DIAGNOSTIC_TRAJECTORY_VERSION,
    conversationId: 'conv-test',
    traceIds: ['trace-test'],
    startedAt: 0,
    finishedAt: null,
    stepCount: evidenceEvents.length,
    inputTokens: 0,
    goal: null,
    finalAnswer,
    answerKind: finalAnswer ? 'user_answer' : 'none',
    terminalState: finalAnswer ? 'completed' : 'no_terminal_answer',
    // The completion mode is never inferred from the presence of a final
    // answer; it defaults to unknown (abstain) and tests declare it explicitly.
    completionMode: 'unknown',
    authoritativeRunEnded: evidenceEvents.length > 0,
    goalEventIndex: null,
    finalAnswerEventIndex: finalAnswerEvent ? evidenceEvents.length : null,
    terminalTailEventIndex: finalAnswerEvent ? evidenceEvents.length : null,
    terminalTailText: finalAnswer ?? null,
    terminalArtifactEventIndex: null,
    terminalArtifactText: null,
    events,
    coverage: {
      messageCount: finalAnswerEvent ? 1 : 0,
      sampledStepCount: evidenceEvents.length,
      totalStepCount: evidenceEvents.length,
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
  };
}

function makeEvent(
  overrides: Partial<DiagnosticTrajectoryEvent> & {
    eventId: string;
    kind: DiagnosticTrajectoryEvent['kind'];
    sequence: number;
  },
): DiagnosticTrajectoryEvent {
  const ref = overrides.evidenceRefs?.[0] ?? makeRef(overrides.sequence);
  const metadata = overrides.metadata ?? {};
  return {
    title: '',
    content: null,
    status: 'ok',
    role: null,
    participantId: null,
    participantName: null,
    participantRole: null,
    toolName: null,
    spanType: null,
    operationName: null,
    toolInteractionKind:
      overrides.kind === 'tool_call' ? 'call' : overrides.kind === 'tool_result' ? 'result' : null,
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    traceId: ref.traceId,
    spanId: ref.spanId,
    parentSpanId: null,
    invocationId: null,
    stepIndex: overrides.sequence,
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
    metadata,
    ...overrides,
  };
}

export function makeRef(index: number): DiagnosticEvidenceRef {
  return {
    eventId: `event-${index}`,
    traceId: 'trace-test',
    spanId: `span-${index}`,
    stepIndex: index,
    source: 'span',
  };
}
