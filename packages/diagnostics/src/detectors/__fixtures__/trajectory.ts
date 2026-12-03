import type {
  ConversationCompletionMode,
  ConversationGenAiSemantics,
  ConversationTrajectoryEvent,
  ConversationTrajectoryEventStatus,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import { emptyConversationGenAiSemantics } from '@provon/observability/conversation/trajectory';
import { projectDiagnosticTrajectory } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import type { DetectorInput, DetectorEnvironment } from '../types.js';

export interface TestTrajectoryInput {
  conversationId?: string;
  traceIds?: string[];
  userGoal?: string;
  finalAnswer?: string | null;
  terminalState?: 'completed' | 'failed' | 'no_terminal_answer' | 'unknown';
  /**
   * The fact-layer completion mode. Defaults to `unknown` (mandatory
   * abstention): a test that wants a final-required mode to resolve to
   * `confirmed_absent` must explicitly pass `'final-message'` or `'either'`.
   */
  completionMode?: ConversationCompletionMode;
  /**
   * Whether the run ended authoritatively. Defaults to true when coverage is
   * complete (no omitted steps), false otherwise.
   */
  authoritativeRunEnded?: boolean;
  steps?: TestStep[];
  stepCount?: number;
  metadata?: Record<string, unknown>;
}

export interface TestStep {
  sequence?: number;
  title?: string;
  toolName?: string | null;
  kind?:
    | 'reasoning'
    | 'tool_call'
    | 'tool_result'
    | 'agent'
    | 'workflow'
    | 'retrieval'
    | 'handoff'
    | 'other';
  handoffTarget?: string | null;
  status?: string;
  isError?: boolean;
  inputPreview?: string | null;
  outputPreview?: string | null;
  dataSourceId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  metadata?: Record<string, unknown>;
}

export function buildDetectorInput(
  trajectory: ConversationTrajectoryEvidence,
  env: DetectorEnvironment = defaultDetectorEnvironment(),
): DetectorInput {
  const diagnosticTrajectory = projectDiagnosticTrajectory(trajectory, env);
  return {
    trajectory: diagnosticTrajectory,
    ledger: buildLedger(diagnosticTrajectory, env),
    env,
  };
}

export function trajectory(overrides: TestTrajectoryInput = {}): ConversationTrajectoryEvidence {
  const steps = overrides.steps ?? [];
  const userGoal = overrides.userGoal ?? 'Analyze this problem.';
  const finalAnswer = overrides.finalAnswer ?? null;
  const traceIds = overrides.traceIds ?? ['trace-1'];
  const lastStepSequence = steps.reduce(
    (max, item, index) => Math.max(max, item.sequence ?? index + 1),
    0,
  );
  const events: ConversationTrajectoryEvent[] = [
    messageEvent({
      id: 'event-user',
      sequence: 0,
      role: 'user',
      text: userGoal,
      traceId: traceIds[0]!,
      spanId: 'span-user',
    }),
    ...steps.map((item, index) => stepEvent(index, item, traceIds[0]!)),
    ...(finalAnswer
      ? [
          messageEvent({
            id: 'event-final',
            sequence: lastStepSequence + 1,
            role: 'assistant',
            text: finalAnswer,
            traceId: traceIds[0]!,
            spanId: 'span-final',
          }),
        ]
      : []),
  ];
  const terminalState =
    overrides.terminalState ??
    (finalAnswer ? 'completed' : events.length > 0 ? 'no_terminal_answer' : 'unknown');
  const totalEventCount = overrides.stepCount ?? steps.length;
  const coverage = coverageForSteps(steps, totalEventCount);
  // Default the fact-layer mode to `unknown` (mandatory abstention). Tests
  // that exercise the final-required path must opt in explicitly.
  const completionMode = overrides.completionMode ?? 'unknown';
  // Default authoritative run end to "coverage is complete and there is activity".
  const authoritativeRunEnded =
    overrides.authoritativeRunEnded ?? (coverage.omittedEventCount === 0 && steps.length > 0);
  return {
    version: 'conversation-trajectory-v2',
    conversationId: overrides.conversationId ?? 'conv-1',
    traceIds,
    rootEventIds: ['event-user'],
    startedAt: 1000,
    finishedAt: 2000,
    events,
    goal: { text: userGoal, eventIds: ['event-user'] },
    terminal:
      terminalState === 'completed' && finalAnswer
        ? {
            state: 'completed',
            completionMode,
            authoritativeRunEnded,
            finalAnswer: { text: finalAnswer, eventId: 'event-final' },
          }
        : { state: terminalState, completionMode, authoritativeRunEnded, finalAnswer: null },
    feedback: [],
    coverage: {
      sampledEventCount: coverage.sampledEventCount,
      totalEventCount,
      omittedEventCount: coverage.omittedEventCount,
      omittedSegments: coverage.omittedSegments,
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: {
      traceCount: traceIds.length,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
    metadata: overrides.metadata ?? {},
  };
}

export function step(index: number, overrides: TestStep = {}): TestStep {
  return { sequence: index, ...overrides };
}

function coverageForSteps(
  steps: readonly TestStep[],
  totalEventCount: number,
): Pick<
  ConversationTrajectoryEvidence['coverage'],
  'sampledEventCount' | 'omittedEventCount' | 'omittedSegments'
> {
  const sampledSequences = [...new Set(steps.map((item, index) => item.sequence ?? index))].sort(
    (a, b) => a - b,
  );
  const omittedSegments: ConversationTrajectoryEvidence['coverage']['omittedSegments'] = [];
  let previous = -1;
  for (const sequence of sampledSequences) {
    if (sequence > previous + 1) {
      omittedSegments.push({
        startSequence: previous + 1,
        endSequence: sequence - 1,
        eventCount: sequence - previous - 1,
      });
    }
    previous = sequence;
  }
  if (totalEventCount > previous + 1) {
    omittedSegments.push({
      startSequence: previous + 1,
      endSequence: totalEventCount - 1,
      eventCount: totalEventCount - previous - 1,
    });
  }
  return {
    sampledEventCount: sampledSequences.length,
    omittedEventCount: Math.max(0, totalEventCount - sampledSequences.length),
    omittedSegments: omittedSegments.filter((segment) => segment.eventCount > 0),
  };
}

function messageEvent(input: {
  id: string;
  sequence: number;
  role: 'user' | 'assistant';
  text: string;
  traceId: string;
  spanId: string;
}): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  if (input.role === 'user') {
    genAi.content.inputMessages = [{ role: 'user', content: input.text }];
  } else {
    genAi.content.outputMessages = [{ role: 'assistant', content: input.text }];
  }
  return {
    id: input.id,
    parentId: null,
    sequence: input.sequence,
    kind: input.role === 'user' ? 'input_message' : 'output_message',
    status: 'ok',
    title: `${input.role} message`,
    source: {
      kind: 'message',
      traceId: input.traceId,
      spanId: input.spanId,
      parentSpanId: null,
    },
    time: { startMs: 1000 + input.sequence, endMs: 1001 + input.sequence },
    genAi,
    mcp: null,
    content: {
      role: input.role,
      text: input.text,
      blocks: [{ type: 'text', content: input.text }],
    },
    metadata: {},
  };
}

function stepEvent(index: number, input: TestStep, traceId: string): ConversationTrajectoryEvent {
  const sequence = input.sequence ?? index;
  const status = eventStatus(input);
  const text = input.outputPreview ?? input.inputPreview ?? null;
  const genAi = genAiForStep(input);
  return {
    id: `span-${sequence}`,
    parentId: null,
    sequence,
    kind: 'span',
    status,
    title: input.title ?? `step-${index}`,
    source: {
      kind: 'span',
      traceId,
      spanId: `span-${sequence}`,
      parentSpanId: null,
    },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: null, text, blocks: text ? [{ type: 'text', content: text }] : [] },
    metadata: {
      ...input.metadata,
      latencyMs: 1,
    },
  };
}

function eventStatus(input: TestStep): ConversationTrajectoryEventStatus {
  if (input.isError || input.status === 'ERROR') return 'error';
  const text = [input.outputPreview, input.inputPreview].filter(Boolean).join('\n');
  if (/error|failed|failure/i.test(text)) return 'error';
  return 'ok';
}

function genAiForStep(input: TestStep): ConversationGenAiSemantics {
  const genAi = emptyConversationGenAiSemantics();
  genAi.usage.inputTokens = input.inputTokens ?? null;
  genAi.usage.outputTokens = input.outputTokens ?? null;
  if (input.kind === 'retrieval') {
    genAi.spanType = 'retrieval';
    genAi.operationName = 'retrieval';
    genAi.retrieval.dataSourceId = input.dataSourceId ?? null;
    return genAi;
  }
  if (input.kind === 'agent' || input.kind === 'handoff') {
    genAi.spanType = 'invoke_agent';
    genAi.operationName = 'invoke_agent';
    genAi.agent.name = input.handoffTarget ?? input.toolName ?? input.title ?? null;
    return genAi;
  }
  if (input.kind === 'workflow') {
    genAi.spanType = 'invoke_workflow';
    genAi.operationName = 'invoke_workflow';
    genAi.workflow.name = input.toolName ?? input.title ?? null;
    return genAi;
  }
  if (input.kind === 'reasoning' || !input.toolName) {
    genAi.spanType = 'inference';
    genAi.operationName = 'chat';
    return genAi;
  }
  genAi.spanType = 'execute_tool';
  genAi.operationName = 'execute_tool';
  genAi.tool.name = input.toolName;
  genAi.tool.callId = input.sequence === undefined ? null : `span-${input.sequence}`;
  genAi.tool.callArguments = input.inputPreview ?? null;
  genAi.tool.callResult = input.outputPreview ?? null;
  return genAi;
}

// ---------------------------------------------------------------------------
// Event builders for constructing ConversationTrajectoryEvent fixtures
// ---------------------------------------------------------------------------

export function userMessage(
  id: string,
  sequence: number,
  text: string,
): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  genAi.content.inputMessages = [{ role: 'user', content: text }];
  return {
    id,
    parentId: null,
    sequence,
    kind: 'input_message',
    status: 'ok',
    title: 'user message',
    source: { kind: 'message', traceId: 'trace-1', spanId: `span-${id}`, parentSpanId: null },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: 'user', text, blocks: [{ type: 'text', content: text }] },
    metadata: {},
  };
}

export function assistantMessage(
  id: string,
  sequence: number,
  text: string,
  status: 'ok' | 'error' = 'ok',
): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  genAi.content.outputMessages = [{ role: 'assistant', content: text }];
  return {
    id,
    parentId: null,
    sequence,
    kind: 'output_message',
    status,
    title: 'assistant message',
    source: { kind: 'message', traceId: 'trace-1', spanId: `span-${id}`, parentSpanId: null },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: 'assistant', text, blocks: [{ type: 'text', content: text }] },
    metadata: {},
  };
}

/**
 * A tool *call* side (an assistant invoking a tool, before any result). This
 * mirrors the ATD projection of a `tool_call` content block and yields a
 * `tool_call` diagnostic node carrying the structured arguments.
 */
export function toolCallStep(
  id: string,
  sequence: number,
  name: string,
  args: unknown,
): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  genAi.spanType = 'execute_tool';
  genAi.operationName = 'execute_tool';
  genAi.tool.name = name;
  genAi.tool.callId = id;
  genAi.tool.callArguments = args;
  return {
    id,
    parentId: null,
    sequence,
    kind: 'span',
    status: 'ok',
    title: name,
    source: { kind: 'span', traceId: 'trace-1', spanId: `span-${id}`, parentSpanId: null },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: null, text: null, blocks: [] },
    metadata: {},
  };
}

export function invokeAgent(
  id: string,
  sequence: number,
  agentName: string,
): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  genAi.spanType = 'invoke_agent';
  genAi.operationName = 'invoke_agent';
  genAi.agent.name = agentName;
  return {
    id,
    parentId: null,
    sequence,
    kind: 'span',
    status: 'ok',
    title: `handoff to ${agentName}`,
    source: { kind: 'span', traceId: 'trace-1', spanId: `span-${id}`, parentSpanId: null },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: null, text: `Invoking ${agentName}`, blocks: [] },
    metadata: {},
  };
}

export function makeFixtureTrajectory(
  options: {
    conversationId?: string;
    events?: ConversationTrajectoryEvent[];
  } = {},
): ConversationTrajectoryEvidence {
  const conversationId = options.conversationId ?? 'conv-fixture';
  const events = options.events ?? [];
  const userGoalEvent = events.find(
    (event) => event.kind === 'input_message' && event.content.role === 'user',
  );
  const finalAnswerEvent = [...events]
    .reverse()
    .find((event) => event.kind === 'output_message' && event.content.role === 'assistant');

  return {
    version: 'conversation-trajectory-v2',
    conversationId,
    traceIds: ['trace-1'],
    rootEventIds: userGoalEvent ? [userGoalEvent.id] : [],
    startedAt: 1000,
    finishedAt: 2000,
    events,
    goal: userGoalEvent?.content.text
      ? { text: userGoalEvent.content.text, eventIds: [userGoalEvent.id] }
      : null,
    terminal: finalAnswerEvent?.content.text
      ? {
          state: 'completed',
          completionMode: 'unknown',
          authoritativeRunEnded: events.length > 0,
          finalAnswer: { text: finalAnswerEvent.content.text, eventId: finalAnswerEvent.id },
        }
      : {
          state: events.length > 0 ? 'no_terminal_answer' : 'unknown',
          completionMode: 'unknown',
          authoritativeRunEnded: events.length > 0,
          finalAnswer: null,
        },
    feedback: [],
    coverage: {
      sampledEventCount: events.length,
      totalEventCount: events.length,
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
    totals: {
      traceCount: 1,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
    metadata: {},
  };
}
