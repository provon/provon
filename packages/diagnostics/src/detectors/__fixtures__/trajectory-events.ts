import { emptyConversationGenAiSemantics } from '@provon/observability/conversation/trajectory';
import type {
  ConversationGenAiSemantics,
  ConversationTrajectoryEvent,
  ConversationTrajectoryEventKind,
  ConversationTrajectoryEventStatus,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import {
  projectDiagnosticTrajectory,
  READ_ONLY_CONSTRAINT_KEY,
} from '../../trajectory/projection.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { buildLedger } from '../../facts/ledger.js';
import type { DetectorInput } from '../types.js';

export function makeDetectorInput(
  events: ConversationTrajectoryEvent[],
  options: { goal?: string; finalAnswer?: string; readOnlyConstraint?: boolean } = {},
): DetectorInput {
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  const firstId = sorted[0]?.id ?? 'none';
  const lastId = sorted.at(-1)?.id ?? firstId;

  const goalText =
    options.goal ??
    sorted.find((event) => event.kind === 'input_message' && event.content.role === 'user')?.content
      .text ??
    null;

  const finalAnswerEvent = [...sorted]
    .reverse()
    .find((event) => event.kind === 'output_message' && event.content.role === 'assistant');
  const finalAnswerText = options.finalAnswer ?? finalAnswerEvent?.content.text ?? null;

  const evidence: ConversationTrajectoryEvidence = {
    version: 'conversation-trajectory-v2',
    conversationId: 'conv-test',
    traceIds: ['trace-1'],
    rootEventIds: [firstId],
    startedAt: 0,
    finishedAt: 1000,
    events: sorted,
    goal: goalText
      ? {
          text: goalText,
          eventIds: sorted
            .filter((event) => event.kind === 'input_message' && event.content.role === 'user')
            .map((event) => event.id),
        }
      : null,
    terminal: {
      state: finalAnswerText ? 'completed' : 'unknown',
      finalAnswer: finalAnswerText
        ? { text: finalAnswerText, eventId: finalAnswerEvent?.id ?? lastId }
        : null,
    },
    feedback: [],
    coverage: {
      sampledEventCount: sorted.length,
      totalEventCount: sorted.length,
      omittedEventCount: 0,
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
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
  };

  const diagnosticTrajectory = projectDiagnosticTrajectory(evidence, defaultDetectorEnvironment());
  if (options.readOnlyConstraint) {
    diagnosticTrajectory.events.push({
      eventId: 'constraint:read-only',
      kind: 'constraint',
      title: 'Read-only constraint',
      content: 'Do not mutate files.',
      sequence: -1,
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
      traceId: null,
      spanId: null,
      parentSpanId: null,
      invocationId: null,
      stepIndex: -1,
      source: 'derived',
      inputPreview: null,
      outputPreview: null,
      inputTokens: null,
      isGoal: false,
      isFinalAnswer: false,
      isNegativeResult: false,
      isMutationStep: false,
      isVerificationStep: false,
      evidenceRefs: [],
      metadata: { constraintKey: READ_ONLY_CONSTRAINT_KEY },
    });
  }

  const env = defaultDetectorEnvironment();
  return {
    trajectory: diagnosticTrajectory,
    ledger: buildLedger(diagnosticTrajectory, env),
    env,
  };
}

export function toolCall(
  sequence: number,
  name: string,
  args?: unknown,
  callId = `${name}-${sequence}`,
): ConversationTrajectoryEvent {
  return baseEvent(sequence, 'span', `call ${name}`, {
    genAi: makeGenAi({
      spanType: 'execute_tool',
      operationName: 'execute_tool',
      tool: {
        name,
        callId,
        description: null,
        type: null,
        callArguments: args ?? null,
        callResult: null,
      },
    }),
  });
}

export function toolResult(
  sequence: number,
  name: string,
  result: unknown,
  contentText?: string,
  callId = `${name}-${sequence}`,
  status: ConversationTrajectoryEventStatus = 'ok',
): ConversationTrajectoryEvent {
  const text = contentText ?? (typeof result === 'string' ? result : null);
  return baseEvent(sequence, 'span', `result ${name}`, {
    status,
    genAi: makeGenAi({
      spanType: 'execute_tool',
      operationName: 'execute_tool',
      tool: {
        name,
        callId,
        description: null,
        type: null,
        callArguments: null,
        callResult: result,
      },
    }),
    content: { role: 'tool', text, blocks: [] },
  });
}

export function assistantMessage(sequence: number, content: string): ConversationTrajectoryEvent {
  return baseEvent(sequence, 'output_message', content, {
    content: { role: 'assistant', text: content, blocks: [] },
  });
}

export function userMessage(sequence: number, content: string): ConversationTrajectoryEvent {
  return baseEvent(sequence, 'input_message', content, {
    content: { role: 'user', text: content, blocks: [] },
  });
}

export function systemMessage(sequence: number, content: string): ConversationTrajectoryEvent {
  return baseEvent(sequence, 'input_message', content, {
    content: { role: 'system', text: content, blocks: [] },
  });
}

function baseEvent(
  sequence: number,
  kind: ConversationTrajectoryEventKind,
  title: string,
  overrides: Partial<ConversationTrajectoryEvent> = {},
): ConversationTrajectoryEvent {
  return {
    id: `evt-${sequence}`,
    parentId: null,
    sequence,
    kind,
    status: 'ok',
    title,
    source: {
      kind: 'span',
      traceId: 'trace-1',
      spanId: `span-${sequence}`,
      parentSpanId: null,
    },
    time: { startMs: null, endMs: null },
    genAi: emptyConversationGenAiSemantics(),
    mcp: null,
    content: { role: null, text: null, blocks: [] },
    metadata: {},
    ...overrides,
  };
}

function makeGenAi(
  overrides: Partial<ConversationGenAiSemantics> = {},
): ConversationGenAiSemantics {
  const base = emptyConversationGenAiSemantics();
  const merged: ConversationGenAiSemantics = { ...base, ...overrides };
  if (overrides.tool) {
    merged.tool = { ...base.tool, ...overrides.tool };
  }
  return merged;
}
