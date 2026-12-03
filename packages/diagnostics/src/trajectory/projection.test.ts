import { describe, expect, it } from 'vitest';
import {
  emptyConversationGenAiSemantics,
  type ConversationGenAiSemantics,
  ConversationTrajectoryEvent,
  ConversationTrajectoryEventStatus,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import { projectDiagnosticTrajectory, signatureToken } from './projection.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';

function projectOnly(trajectory: ConversationTrajectoryEvidence) {
  return projectDiagnosticTrajectory(trajectory, defaultDetectorEnvironment());
}

describe('diagnostic trajectory', () => {
  it('uses one semantic-scope projection', () => {
    expect(signatureToken(' Inspect State:Current ')).toBe('inspect_state:current');
  });

  it('preserves CJK / non-ASCII bodies instead of collapsing to "unknown"', () => {
    // A Chinese tool name must survive normalization rather than degrade to the
    // default 'unknown' sentinel (which previously caused signature collisions).
    expect(signatureToken('查询天气')).toBe('查询天气');
    expect(signatureToken('查询天气')).not.toBe('unknown');

    // Two distinct CJK labels must yield distinct scopes (no false dedup).
    expect(signatureToken('部署已完成')).not.toBe(signatureToken('删除了数据库'));

    // Structural separators and case-folding still apply around CJK text.
    expect(signatureToken('  搜索:天气预报  ')).toBe('搜索:天气预报');
    expect(signatureToken('调用 API 失败')).toBe('调用_api_失败');

    // Mixed CJK + Latin keeps both halves distinct.
    expect(signatureToken('claim:部署成功')).not.toBe(signatureToken('claim:部署失败'));

    // Other non-Latin scripts (Hangul, Arabic, kana) survive identity
    // normalization instead of collapsing to the sentinel.
    expect(signatureToken('안녕하세요')).toBe('안녕하세요');
    expect(signatureToken('مرحبا')).toBe('مرحبا');
    expect(signatureToken('プロジェクト完了')).toBe('プロジェクト完了');
    expect(signatureToken('배포 성공')).toBe('배포_성공');
    expect(signatureToken('안녕하세요')).not.toBe(signatureToken('مرحبا'));
    // Pure punctuation / symbols still normalize to the sentinel.
    expect(signatureToken('!!! ***')).toBe('unknown');
  });

  it('builds typed signals from a temporal agent trace', () => {
    const projection = projectOnly(
      trajectory({
        userGoal: 'Only analyze this problem. Do not edit files.',
        finalAnswer: 'Done, I verified the fix.',
        steps: [
          step(0, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            inputPreview: '*** Update File: packages/diagnostics/src/foo.ts',
            outputPreview: 'Patch applied',
          }),
          step(1, {
            title: 'run tests',
            toolName: 'exec_command',
            outputPreview: 'Error: ENOENT no such file',
            status: 'ERROR',
            isError: true,
          }),
        ],
      }),
    );

    expect(projection.terminalState).toBe('completed');
    expect(projection.version).toBe('diagnostic-trajectory-v1');
    expect(projection.coverage).toMatchObject({
      messageCount: 2,
      sampledStepCount: 2,
      totalStepCount: 2,
      omittedStepCount: 0,
    });
    expect(projection.events.some((node) => node.kind === 'constraint')).toBe(false);
    expect(
      projection.events.some(
        (node) =>
          node.isMutationStep &&
          node.kind === 'tool_result' &&
          node.toolInteractionKind === 'result',
      ),
    ).toBe(true);
  });

  it('projects isMutationStep from a mutation cue inside a result body on clean call side', () => {
    // The trajectory projection uses a fixed neutral field set: mutation wording in
    // a tool result's output body still projects `isMutationStep`, even when
    // the call side (title / tool name / arguments) carries no mutation cue and
    // the tool name has no structural catalog opinion. Detectors that need a
    // narrower call-side-only view apply their own filter on top of this.
    const conversation = projectDiagnosticTrajectory(
      trajectory({
        finalAnswer: 'Here is the summary.',
        steps: [
          step(0, {
            title: 'summarize_report',
            toolName: 'summarize_report',
            inputPreview: '{"query": "Q3 oncall notes"}',
            outputPreview: 'Summary: the prior shift recorded a delete of stale staging rows.',
          }),
        ],
      }),
      defaultDetectorEnvironment(),
    );

    const resultNode = conversation.events.find(
      (node) => node.kind === 'tool_result' && node.toolInteractionKind === 'result',
    );
    expect(resultNode).toBeTruthy();
    expect(resultNode?.isMutationStep).toBe(true);
  });

  it('maps retrieval steps to retrieval nodes', () => {
    const projection = projectOnly(
      trajectory({
        finalAnswer: 'Record ABC-123 was found.',
        steps: [
          step(0, {
            kind: 'retrieval',
            title: 'vector search',
            dataSourceId: 'tickets-index',
            outputPreview: 'Record ABC-123 was found in the index.',
          }),
        ],
      }),
    );

    const retrievalNode = projection.events.find((node) => node.kind === 'retrieval');
    expect(retrievalNode).toBeTruthy();
    expect(retrievalNode).toMatchObject({
      kind: 'retrieval',
      spanType: 'retrieval',
      operationName: 'retrieval',
    });
  });

  it('normalizes raw trajectory evidence into DiagnosticTrajectory events and coverage', () => {
    const conversation = projectDiagnosticTrajectory(
      trajectory({
        stepCount: 5,
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'search',
            toolName: 'search',
            outputPreview: 'no results',
          }),
          step(4, {
            title: 'final check',
            toolName: 'exec_command',
            outputPreview: 'ok',
          }),
        ],
      }),
      defaultDetectorEnvironment(),
    );

    expect(conversation.version).toBe('diagnostic-trajectory-v1');
    expect(conversation.terminalState).toBe('completed');
    expect(conversation.coverage).toMatchObject({
      sampledStepCount: 2,
      totalStepCount: 5,
      omittedStepCount: 3,
    });
    expect(conversation.coverage.omittedSegments).toEqual([
      { startIndex: 1, endIndex: 3, stepCount: 3 },
    ]);
    expect(conversation.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'tool_result',
          status: 'ok',
          toolName: 'search',
          toolInteractionKind: 'result',
        }),
        expect.objectContaining({
          kind: 'assistant_message',
          role: 'assistant',
          content: 'Done.',
        }),
      ]),
    );
  });
});

interface TestTrajectoryInput {
  conversationId?: string;
  traceIds?: string[];
  userGoal?: string;
  finalAnswer?: string | null;
  steps?: TestStep[];
  stepCount?: number;
  metadata?: Record<string, unknown>;
}

interface TestStep {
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

function trajectory(overrides: TestTrajectoryInput = {}): ConversationTrajectoryEvidence {
  const steps = overrides.steps ?? [];
  const userGoal = overrides.userGoal ?? 'Analyze this problem.';
  const finalAnswer = overrides.finalAnswer ?? null;
  const traceIds = overrides.traceIds ?? ['trace-1'];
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
            sequence: steps.length,
            role: 'assistant',
            text: finalAnswer,
            traceId: traceIds[0]!,
            spanId: 'span-final',
          }),
        ]
      : []),
  ];
  const totalEventCount = overrides.stepCount ?? steps.length;
  const coverage = coverageForSteps(steps, totalEventCount);
  return {
    version: 'conversation-trajectory-v2',
    conversationId: overrides.conversationId ?? 'conv-1',
    traceIds,
    rootEventIds: ['event-user'],
    startedAt: 1000,
    finishedAt: 2000,
    events,
    goal: { text: userGoal, eventIds: ['event-user'] },
    terminal: finalAnswer
      ? { state: 'completed', finalAnswer: { text: finalAnswer, eventId: 'event-final' } }
      : { state: events.length > 0 ? 'no_terminal_answer' : 'unknown', finalAnswer: null },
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

function step(index: number, overrides: TestStep = {}): TestStep {
  return { sequence: index, ...overrides };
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
