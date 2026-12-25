import { describe, expect, it, vi } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  AnchorTraceNotFoundError,
  InvalidTrajectoryCursorError,
  listConversationTraces,
  listConversationTrajectory,
  projectTrajectoryPage,
} from './trace-service.js';
import { projectConversationTrace } from './trace-projection.js';
import { CONVERSATION_TRACE_PAGE_SPAN_BUDGET, TRAJECTORY_PAGE_SPAN_BUDGET } from './span-budget.js';
import { prepareTelemetrySpanForWrite } from '../telemetry-span-write.js';
import type {
  BudgetedSpanResult,
  BudgetedTraceReadOptions,
  TracePayloadReader,
} from '../trace/store.js';
import type {
  ListTraceOptions,
  TelemetrySummaryQueryService,
  TraceSummary,
} from '../trace-summary/query-service.js';

const TEST_PROJECT_ID = 'protest';

function summaryRow(patch: Partial<TraceSummary> = {}): TraceSummary {
  return {
    trace_id: 'trace-1',
    root_span_id: null,
    root_span_name: '',
    root_span_started_at: null,
    started_at: 0,
    finished_at: null,
    duration_ms: null,
    span_count: 0,
    error_span_count: 0,
    status: 'OK',
    user_id: null,
    user_hash: null,
    conversation_id: null,
    environments: [],
    types: [],
    models: [],
    providers: [],
    agents: [],
    workflows: [],
    guardrail_hits: {},
    input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: 0,
    total_cost_usd: 0,
    input_preview: null,
    output_preview: null,
    ...patch,
  };
}

function row(traceId: string, startedAt: number, conversationId: string): TraceSummary {
  return summaryRow({ trace_id: traceId, started_at: startedAt, conversation_id: conversationId });
}

function spanMap(spans: readonly OTelSpan[]): Map<string, OTelSpan[]> {
  const map = new Map<string, OTelSpan[]>();
  for (const span of spans) {
    const group = map.get(span.trace_id);
    if (group) group.push(span);
    else map.set(span.trace_id, [span]);
  }
  return map;
}

function chatCall(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  inputMessages: readonly unknown[];
  outputMessages: readonly unknown[];
  parentSpanId?: string | null;
  inputTokens?: number;
}): OTelSpan {
  const attributes: Record<string, unknown> = {
    'gen_ai.operation.name': 'chat',
    'gen_ai.input.messages': [...options.inputMessages],
    'gen_ai.output.messages': [...options.outputMessages],
  };
  if (options.inputTokens !== undefined)
    attributes['gen_ai.usage.input_tokens'] = options.inputTokens;
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: options.parentSpanId ?? null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes,
  }).enrichedSpan;
}

function plainSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  parentSpanId?: string | null;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: options.parentSpanId ?? null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: {},
  }).enrichedSpan;
}

function attributedSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  attributes: Record<string, unknown>;
  parentSpanId?: string | null;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: options.parentSpanId ?? null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: options.attributes,
  }).enrichedSpan;
}

function toolSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  parentSpanId?: string | null;
  toolName: string;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: options.parentSpanId ?? null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': options.toolName,
    },
  }).enrichedSpan;
}

/** Queued canned rows per listTraces call; no filtering or pagination logic. */
function summaryQuery(queuedRows: readonly (readonly TraceSummary[])[] = []) {
  const listTraces = vi.fn(
    async (_projectId: string, _opts?: ListTraceOptions): Promise<TraceSummary[]> => [],
  );
  for (const rows of queuedRows) listTraces.mockResolvedValueOnce([...rows]);
  return {
    listTraces,
    getTraceStats: vi.fn(async () => ({
      start_ms: 0,
      end_ms: 0,
      bucket_ms: 0,
      buckets: [],
      issue_counts: { all: 0, errors: 0, guardrails: 0 },
    })),
    listConversations: vi.fn(async () => []),
    listUsers: vi.fn(async () => []),
  } satisfies TelemetrySummaryQueryService;
}

function spanReader(
  options: {
    spansByTraceId?: ReadonlyMap<string, readonly OTelSpan[]>;
    truncated?: boolean;
  } = {},
) {
  const spansByTraceId = new Map(options.spansByTraceId);
  const listTraceSpansForTraceIds = vi.fn(
    async (
      _projectId: string,
      traceIds: readonly string[],
      _opts: BudgetedTraceReadOptions,
    ): Promise<BudgetedSpanResult> => ({
      spans: traceIds.flatMap((traceId) => spansByTraceId.get(traceId) ?? []),
      truncated: options.truncated ?? false,
    }),
  );
  const listTraceSpansByKeys = vi.fn(async (): Promise<OTelSpan[]> => []);
  const getConversationSpan = vi.fn(async (): Promise<OTelSpan | null> => null);
  return {
    listTraceSpansForTraceIds,
    listTraceSpansByKeys,
    getConversationSpan,
  } satisfies TracePayloadReader;
}

const outlinePairs = (messages: readonly { role: string; preview: string | null }[]) =>
  messages.map((message) => [message.role, message.preview]);

// ---------------------------------------------------------------------------
// Pure projection: projectTrajectoryPage over explicit rows and spans
// ---------------------------------------------------------------------------

describe('projectTrajectoryPage (pure projection)', () => {
  it('reconstructs multiple turns inside one session trace and keeps each message on its source span', () => {
    const system = { role: 'system', content: 'You are the assistant.' };
    const firstUser = { role: 'user', content: '你好' };
    const firstAssistant = { role: 'assistant', content: '你好！' };
    const secondInputAssistant = {
      role: 'assistant',
      finish_reason: 'completed',
      content: '你好！',
    };
    const secondUser = { role: 'user', content: '你会做什么' };
    const secondAssistant = { role: 'assistant', content: '我可以协助开发。' };

    const rows: TraceSummary[] = [row('session-trace', 10, 'session-trace')];
    const spans = [
      plainSpan({ traceId: 'session-trace', spanId: 'session-root', startMs: 10 }),
      plainSpan({
        traceId: 'session-trace',
        spanId: 'turn-1-request',
        startMs: 11,
        parentSpanId: 'session-root',
      }),
      chatCall({
        traceId: 'session-trace',
        spanId: 'turn-1-model',
        startMs: 12,
        parentSpanId: 'turn-1-request',
        inputMessages: [system, firstUser],
        outputMessages: [firstAssistant],
        inputTokens: 100,
      }),
      plainSpan({
        traceId: 'session-trace',
        spanId: 'title-request',
        startMs: 13,
        parentSpanId: 'session-root',
      }),
      chatCall({
        traceId: 'session-trace',
        spanId: 'title-model',
        startMs: 14,
        parentSpanId: 'title-request',
        inputMessages: [
          { role: 'system', content: 'Generate a concise title.' },
          { role: 'user', content: 'Title this session.' },
        ],
        outputMessages: [{ role: 'assistant', content: 'Greeting' }],
        inputTokens: 500,
      }),
      plainSpan({
        traceId: 'session-trace',
        spanId: 'turn-2-request',
        startMs: 20,
        parentSpanId: 'session-root',
      }),
      chatCall({
        traceId: 'session-trace',
        spanId: 'gw26tmbfiksrhx8',
        startMs: 21,
        parentSpanId: 'turn-2-request',
        inputMessages: [system, firstUser, secondInputAssistant, secondUser],
        outputMessages: [secondAssistant],
        inputTokens: 110,
      }),
      toolSpan({
        traceId: 'session-trace',
        spanId: 'turn-2-tool',
        startMs: 22,
        parentSpanId: 'turn-2-request',
        toolName: 'lookup',
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 50,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    expect(page.turns).toHaveLength(2);
    expect(page.turns.flatMap((turn) => turn.steps).map((step) => step.step_number)).toEqual([
      1, 2,
    ]);
    const firstStep = page.turns[0]?.steps[0];
    expect(firstStep?.model_call.span_id).toBe('turn-1-model');
    expect(outlinePairs(firstStep?.input_messages ?? [])).toEqual([
      ['system', 'You are the assistant.'],
      ['user', '你好'],
    ]);
    expect(outlinePairs(firstStep?.output_messages ?? [])).toEqual([['assistant', '你好！']]);
    const secondStep = page.turns[1]?.steps[0];
    expect(secondStep?.model_call.span_id).toBe('gw26tmbfiksrhx8');
    // The continuation delta is preserved: only the new user message is new.
    expect(outlinePairs(secondStep?.input_messages ?? [])).toEqual([['user', '你会做什么']]);
    expect(outlinePairs(secondStep?.output_messages ?? [])).toEqual([
      ['assistant', '我可以协助开发。'],
    ]);
    expect(
      page.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id),
    ).not.toContain('title-model');
    // The outline model call never carries message bodies.
    expect(
      page.turns
        .flatMap((turn) => turn.steps)
        .every((step) => !('output_messages' in step.model_call)),
    ).toBe(true);
    expect(secondStep?.operations.map((operation) => operation.span_id)).toEqual(['turn-2-tool']);
    // The producer emits explicit content refs: current span key plus the
    // previous foreground call used as the input-delta baseline.
    const outlineSteps = page.turns.flatMap((turn) => turn.steps);
    expect(outlineSteps[0]?.content_ref.currentSpan).toEqual({
      traceId: 'session-trace',
      spanId: 'turn-1-model',
    });
    expect(outlineSteps[0]?.content_ref.previousSpan).toBeNull();
    expect(outlineSteps[1]?.content_ref.currentSpan).toEqual({
      traceId: 'session-trace',
      spanId: 'gw26tmbfiksrhx8',
    });
    expect(outlineSteps[1]?.content_ref.previousSpan).toEqual({
      traceId: 'session-trace',
      spanId: 'turn-1-model',
    });
  });

  it('projects kana, Hangul, Arabic and accented-Latin message previews without loss', () => {
    const rows: TraceSummary[] = [row('i18n-trace', 10, 'i18n-conversation')];
    const spans = [
      plainSpan({ traceId: 'i18n-trace', spanId: 'i18n-root', startMs: 10 }),
      chatCall({
        traceId: 'i18n-trace',
        spanId: 'i18n-model',
        startMs: 11,
        parentSpanId: 'i18n-root',
        inputMessages: [
          { role: 'system', content: 'You are the assistant.' },
          { role: 'user', content: 'こんにちは、手伝ってください' },
        ],
        outputMessages: [
          { role: 'assistant', content: '안녕하세요! 무엇을 도와드릴까요?' },
          { role: 'assistant', content: 'مرحبا، كيف يمكنني مساعدتك؟' },
          { role: 'assistant', content: 'cafétéria naïve résumé ñ' },
        ],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 50,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    const steps = page.turns.flatMap((turn) => turn.steps);
    expect(steps).toHaveLength(1);
    expect(outlinePairs(steps[0]?.input_messages ?? [])).toEqual([
      ['system', 'You are the assistant.'],
      ['user', 'こんにちは、手伝ってください'],
    ]);
    expect(outlinePairs(steps[0]?.output_messages ?? [])).toEqual([
      ['assistant', '안녕하세요! 무엇을 도와드릴까요?'],
      ['assistant', 'مرحبا، كيف يمكنني مساعدتك؟'],
      ['assistant', 'cafétéria naïve résumé ñ'],
    ]);
  });

  it('excludes HTTP and synthesized wrapper spans that lack inference evidence', () => {
    const rows: TraceSummary[] = [row('session-trace', 10, 'session-trace')];
    const spans = [
      attributedSpan({
        traceId: 'session-trace',
        spanId: 'http-wrapper',
        startMs: 10,
        attributes: {
          'gen_ai.agent.name': 'deepseek-harness',
          'gateway.operation.name': 'chat',
          'gateway.request.model': 'kimi-k2.7-code',
          'gateway.usage.input_tokens': 100,
        },
      }),
      attributedSpan({
        traceId: 'session-trace',
        spanId: 'synthesized-root',
        startMs: 11,
        attributes: {
          'gen_ai.agent.name': 'deepseek-harness',
          'provon.trace.root': true,
        },
      }),
      chatCall({
        traceId: 'session-trace',
        spanId: 'chat-model',
        startMs: 12,
        inputMessages: [{ role: 'user', content: 'Hello' }],
        outputMessages: [{ role: 'assistant', content: 'Hi' }],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 50,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    expect(page.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id)).toEqual(
      ['chat-model'],
    );
  });

  it('flattens model calls across trace boundaries into one chronological trajectory', () => {
    const rows: TraceSummary[] = [
      row('trace-a', 10, 'conv-multi-trace'),
      row('trace-b', 20, 'conv-multi-trace'),
    ];
    const spans = [
      chatCall({
        traceId: 'trace-a',
        spanId: 'llm-a',
        startMs: 10,
        inputMessages: [{ role: 'user', content: 'turn one' }],
        outputMessages: [{ role: 'assistant', content: 'answer one' }],
      }),
      chatCall({
        traceId: 'trace-b',
        spanId: 'llm-b1',
        startMs: 20,
        inputMessages: [{ role: 'user', content: 'turn two' }],
        outputMessages: [{ role: 'assistant', content: 'answer two' }],
      }),
      chatCall({
        traceId: 'trace-b',
        spanId: 'llm-b2',
        startMs: 30,
        inputMessages: [
          { role: 'user', content: 'turn two' },
          { role: 'assistant', content: 'answer two' },
          { role: 'user', content: 'turn three' },
        ],
        outputMessages: [{ role: 'assistant', content: 'answer three' }],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 50,
      anchorTraceId: 'trace-b',
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    expect(
      page.turns
        .flatMap((turn) => turn.steps)
        .map((step) => [step.model_call.trace_id, step.model_call.span_id]),
    ).toEqual([
      ['trace-a', 'llm-a'],
      ['trace-b', 'llm-b1'],
      ['trace-b', 'llm-b2'],
    ]);
    expect(page.pagination).toEqual({ limit: 50, prevCursor: null, nextCursor: null });
    expect(page.traceGroups.map((group) => group.traceId)).toEqual(['trace-a', 'trace-b']);
    expect(page.spanSummaries.map((summary) => summary.spanId)).toEqual([
      'llm-a',
      'llm-b1',
      'llm-b2',
    ]);
    expect(page.totalSpanCount).toBe(3);
    expect(page.spansTruncated).toBe(false);
    // Producer-built refs walk the cross-trace foreground chain, including the
    // previous trace's span as the delta baseline.
    const chainSteps = page.turns.flatMap((turn) => turn.steps);
    expect(chainSteps.map((step) => step.content_ref.currentSpan)).toEqual([
      { traceId: 'trace-a', spanId: 'llm-a' },
      { traceId: 'trace-b', spanId: 'llm-b1' },
      { traceId: 'trace-b', spanId: 'llm-b2' },
    ]);
    expect(chainSteps[0]?.content_ref.previousSpan).toBeNull();
    expect(chainSteps[1]?.content_ref.previousSpan).toEqual({
      traceId: 'trace-a',
      spanId: 'llm-a',
    });
    expect(chainSteps[2]?.content_ref.previousSpan).toEqual({
      traceId: 'trace-b',
      spanId: 'llm-b1',
    });
  });

  it('does not repeat an unchanged system prompt across stateless turns', () => {
    const system = {
      role: 'system',
      parts: [{ type: 'text', content: 'You are the reviewer subagent.' }],
    };
    const firstUser = { role: 'user', content: 'Review the contract.' };
    const secondUser = { role: 'user', content: 'Confirm the outcome.' };
    const rows: TraceSummary[] = [
      row('trace-a', 10, 'conv-stateless'),
      row('trace-b', 20, 'conv-stateless'),
    ];
    const spans = [
      chatCall({
        traceId: 'trace-a',
        spanId: 'llm-a',
        startMs: 10,
        inputMessages: [system, firstUser],
        outputMessages: [{ role: 'assistant', content: 'Done.' }],
      }),
      chatCall({
        traceId: 'trace-b',
        spanId: 'llm-b',
        startMs: 20,
        inputMessages: [system, secondUser],
        outputMessages: [{ role: 'assistant', content: 'Recorded.' }],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 50,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    const steps = page.turns.flatMap((turn) => turn.steps);
    expect(steps).toHaveLength(2);
    expect(outlinePairs(steps[0]?.input_messages ?? [])).toEqual([
      ['system', 'You are the reviewer subagent.'],
      ['user', 'Review the contract.'],
    ]);
    expect(outlinePairs(steps[1]?.input_messages ?? [])).toEqual([
      ['user', 'Confirm the outcome.'],
    ]);
  });

  it('groups consecutive tool-loop model calls into multiple steps of one turn', () => {
    const rows: TraceSummary[] = [row('tool-loop-trace', 10, 'tool-loop-conversation')];
    const userInput = [{ role: 'user', content: 'Find the weather' }];
    const toolRequest = [{ role: 'assistant', content: 'Calling weather tool' }];
    const toolResult = { role: 'tool', content: 'Sunny' };
    const spans = [
      chatCall({
        traceId: 'tool-loop-trace',
        spanId: 'step-1',
        startMs: 10,
        inputMessages: userInput,
        outputMessages: toolRequest,
      }),
      chatCall({
        traceId: 'tool-loop-trace',
        spanId: 'step-2',
        startMs: 20,
        inputMessages: [...userInput, ...toolRequest, toolResult],
        outputMessages: [{ role: 'assistant', content: 'It is sunny.' }],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 10,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]?.steps.map((step) => step.model_call.span_id)).toEqual([
      'step-1',
      'step-2',
    ]);
    expect(page.turns[0]?.steps.map((step) => step.step_number)).toEqual([1, 2]);
    expect(page.turns[0]?.steps[0]?.input_messages.map((message) => message.role)).toEqual([
      'user',
    ]);
    expect(page.turns[0]?.steps[1]?.input_messages.map((message) => message.role)).toEqual([
      'tool',
    ]);
    const loopSteps = page.turns[0]?.steps ?? [];
    expect(loopSteps[0]?.content_ref.currentSpan).toEqual({
      traceId: 'tool-loop-trace',
      spanId: 'step-1',
    });
    expect(loopSteps[0]?.content_ref.previousSpan).toBeNull();
    expect(loopSteps[1]?.content_ref.currentSpan).toEqual({
      traceId: 'tool-loop-trace',
      spanId: 'step-2',
    });
    expect(loopSteps[1]?.content_ref.previousSpan).toEqual({
      traceId: 'tool-loop-trace',
      spanId: 'step-1',
    });
  });

  it('keeps tool-loop steps when tool-call output messages are represented only by later tool results', () => {
    const rows: TraceSummary[] = [row('tool-loop-trace', 10, 'tool-loop-conversation')];
    const assistantDecision = { role: 'assistant', content: 'I will inspect the files.' };
    const toolCall = {
      role: 'assistant',
      parts: [
        {
          type: 'tool_call',
          id: 'read-1',
          name: 'read',
          arguments: { file_path: 'README.md' },
        },
      ],
    };
    const toolResult = { role: 'tool', tool_call_id: 'read-1', content: 'Project overview' };
    const spans = [
      chatCall({
        traceId: 'tool-loop-trace',
        spanId: 'step-1',
        startMs: 10,
        inputMessages: [{ role: 'user', content: 'Inspect the project' }],
        outputMessages: [assistantDecision, toolCall],
      }),
      chatCall({
        traceId: 'tool-loop-trace',
        spanId: 'step-2',
        startMs: 20,
        inputMessages: [
          { role: 'user', content: 'Inspect the project' },
          assistantDecision,
          toolResult,
        ],
        outputMessages: [{ role: 'assistant', content: 'The project is Provon.' }],
      }),
    ];

    const page = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 10,
      hasMoreOlder: false,
      hasMoreNewer: false,
    });

    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]?.steps.map((step) => step.model_call.span_id)).toEqual([
      'step-1',
      'step-2',
    ]);
    expect(outlinePairs(page.turns[0]?.steps[1]?.input_messages ?? [])).toEqual([
      ['tool', 'Project overview'],
    ]);
  });

  it('paginates without splitting a multi-step turn', () => {
    const rows: TraceSummary[] = [row('paged-trace', 10, 'paged-conversation')];
    const firstUser = [{ role: 'user', content: 'first turn' }];
    const firstDraft = [{ role: 'assistant', content: 'tool request' }];
    const firstToolResult = { role: 'tool', content: 'tool result' };
    const firstAnswer = [{ role: 'assistant', content: 'first answer' }];
    const spans = [
      chatCall({
        traceId: 'paged-trace',
        spanId: 'turn-1-step-1',
        startMs: 10,
        inputMessages: firstUser,
        outputMessages: firstDraft,
      }),
      chatCall({
        traceId: 'paged-trace',
        spanId: 'turn-1-step-2',
        startMs: 20,
        inputMessages: [...firstUser, ...firstDraft, firstToolResult],
        outputMessages: firstAnswer,
      }),
      chatCall({
        traceId: 'paged-trace',
        spanId: 'turn-2-step-1',
        startMs: 30,
        inputMessages: [
          ...firstUser,
          ...firstDraft,
          firstToolResult,
          ...firstAnswer,
          { role: 'user', content: 'second turn' },
        ],
        outputMessages: [{ role: 'assistant', content: 'second answer' }],
      }),
    ];

    const first = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 1,
      anchorTraceId: 'paged-trace',
      anchorSpanId: 'turn-1-step-1',
      hasMoreOlder: false,
      hasMoreNewer: false,
    });
    expect(first.turns).toHaveLength(1);
    expect(first.turns[0]?.steps.map((step) => step.model_call.span_id)).toEqual([
      'turn-1-step-1',
      'turn-1-step-2',
    ]);
    expect(first.pagination.nextCursor?.spanId).toBe('turn-1-step-2');

    const second = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 1,
      cursor: {
        direction: 'after',
        startedAt: 20,
        traceId: 'paged-trace',
        spanId: 'turn-1-step-2',
      },
      hasMoreOlder: false,
      hasMoreNewer: false,
    });
    expect(second.turns[0]?.turn_number).toBe(2);
    expect(second.turns[0]?.steps.map((step) => step.model_call.span_id)).toEqual([
      'turn-2-step-1',
    ]);
  });

  it('paginates turns when one trace contains more user turns than the limit', () => {
    const rows: TraceSummary[] = [row('one-trace', 10, 'conv-one-trace')];
    const input1 = [{ role: 'user', content: 'one' }];
    const output1 = [{ role: 'assistant', content: 'answer one' }];
    const input2 = [...input1, ...output1, { role: 'user', content: 'two' }];
    const output2 = [{ role: 'assistant', content: 'answer two' }];
    const input3 = [...input2, ...output2, { role: 'user', content: 'three' }];
    const spans = [
      chatCall({
        traceId: 'one-trace',
        spanId: 'llm-1',
        startMs: 10,
        inputMessages: input1,
        outputMessages: output1,
      }),
      chatCall({
        traceId: 'one-trace',
        spanId: 'llm-2',
        startMs: 20,
        inputMessages: input2,
        outputMessages: output2,
      }),
      chatCall({
        traceId: 'one-trace',
        spanId: 'llm-3',
        startMs: 30,
        inputMessages: input3,
        outputMessages: [{ role: 'assistant', content: 'answer three' }],
      }),
    ];

    const first = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 2,
      anchorTraceId: 'one-trace',
      anchorSpanId: 'llm-1',
      hasMoreOlder: false,
      hasMoreNewer: false,
    });
    expect(
      first.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id),
    ).toEqual(['llm-1', 'llm-2']);
    expect(first.pagination.prevCursor).toBeNull();
    expect(first.pagination.nextCursor).toEqual({
      direction: 'after',
      startedAt: 20,
      traceId: 'one-trace',
      spanId: 'llm-2',
    });

    const second = projectTrajectoryPage(rows, spanMap(spans), {
      limit: 2,
      cursor: { direction: 'after', startedAt: 20, traceId: 'one-trace', spanId: 'llm-2' },
      hasMoreOlder: false,
      hasMoreNewer: false,
    });
    expect(
      second.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id),
    ).toEqual(['llm-3']);
    expect(second.pagination.nextCursor).toBeNull();
    expect(second.pagination.prevCursor).toEqual({
      direction: 'before',
      startedAt: 30,
      traceId: 'one-trace',
      spanId: 'llm-3',
    });
  });

  it('throws InvalidTrajectoryCursorError when the cursor resolves to no step', () => {
    const rows: TraceSummary[] = [row('one-trace', 10, 'conv-one-trace')];
    const spans = [
      chatCall({
        traceId: 'one-trace',
        spanId: 'llm-1',
        startMs: 10,
        inputMessages: [{ role: 'user', content: 'one' }],
        outputMessages: [{ role: 'assistant', content: 'answer' }],
      }),
    ];

    expect(() =>
      projectTrajectoryPage(rows, spanMap(spans), {
        limit: 2,
        cursor: { direction: 'after', startedAt: 99, traceId: 'one-trace', spanId: 'missing' },
        hasMoreOlder: false,
        hasMoreNewer: false,
      }),
    ).toThrow(InvalidTrajectoryCursorError);
  });
});

// ---------------------------------------------------------------------------
// Pure projection: projectConversationTrace foreground transcript selection
// ---------------------------------------------------------------------------

describe('projectConversationTrace (foreground transcript projection)', () => {
  it('uses full payload messages instead of a truncated summary preview when inference spans hydrate', () => {
    const longSystemPrompt = `You are Codex. ${'Follow the repository instructions. '.repeat(100)}`;
    const inputMessages = [
      { role: 'system', content: longSystemPrompt },
      { role: 'user', content: 'hi' },
    ];
    const outputMessages = [{ role: 'assistant', content: 'Hello. How can I help?' }];
    const summary = summaryRow({
      trace_id: 'trace-with-messages',
      started_at: 10,
      input_preview: JSON.stringify(inputMessages).slice(0, 2_000),
    });
    const spans = [
      chatCall({
        traceId: 'trace-with-messages',
        spanId: 'span-with-messages',
        startMs: 10,
        inputMessages,
        outputMessages,
      }),
    ];

    const snapshot = projectConversationTrace(summary, spans);

    expect(snapshot.content_fidelity).toBe('full');
    expect(snapshot.messages).toEqual([...inputMessages, ...outputMessages]);
    expect(snapshot.messages[0]).toMatchObject({ role: 'system', content: longSystemPrompt });
    expect(JSON.stringify(snapshot.messages).length).toBeGreaterThan(2_000);
  });

  it('selects messages from one foreground span-tree branch', () => {
    const mainInput = [
      { role: 'system', content: 'You are the coding assistant.' },
      { role: 'user', content: 'Fix the trajectory messages.' },
    ];
    const mainOutput = [{ role: 'assistant', content: 'Implemented the fix.' }];
    const titleInput = [
      { role: 'system', content: 'Generate a concise session title.' },
      { role: 'user', content: 'Title this conversation.' },
    ];
    const titleOutput = [{ role: 'assistant', content: 'Trajectory message fix' }];
    const summary = summaryRow({ trace_id: 'trace-with-sibling-branches', started_at: 10 });
    const spans = [
      plainSpan({ traceId: 'trace-with-sibling-branches', spanId: 'root', startMs: 10 }),
      plainSpan({
        traceId: 'trace-with-sibling-branches',
        spanId: 'main-request',
        startMs: 11,
        parentSpanId: 'root',
      }),
      chatCall({
        traceId: 'trace-with-sibling-branches',
        spanId: 'main-model',
        startMs: 12,
        parentSpanId: 'main-request',
        inputMessages: mainInput,
        outputMessages: mainOutput,
        inputTokens: 1_000,
      }),
      plainSpan({
        traceId: 'trace-with-sibling-branches',
        spanId: 'title-request',
        startMs: 13,
        parentSpanId: 'root',
      }),
      chatCall({
        traceId: 'trace-with-sibling-branches',
        spanId: 'title-model',
        startMs: 14,
        parentSpanId: 'title-request',
        inputMessages: titleInput,
        outputMessages: titleOutput,
        inputTokens: 20,
      }),
    ];

    const snapshot = projectConversationTrace(summary, spans);

    expect(snapshot.messages).toEqual([...mainInput, ...mainOutput]);
    expect(snapshot.input_preview).toBe(
      'You are the coding assistant.\nFix the trajectory messages.',
    );
    expect(snapshot.output_preview).toBe('Implemented the fix.');
  });

  it('uses message payload size when sibling branches do not record prompt tokens', () => {
    const mainInput = [{ role: 'user', content: 'A'.repeat(200) }];
    const titleInput = [{ role: 'user', content: 'Generate a title.' }];
    const summary = summaryRow({ trace_id: 'trace-without-usage', started_at: 10 });
    const spans = [
      plainSpan({ traceId: 'trace-without-usage', spanId: 'root', startMs: 10 }),
      chatCall({
        traceId: 'trace-without-usage',
        spanId: 'main-model',
        startMs: 11,
        parentSpanId: 'root',
        inputMessages: mainInput,
        outputMessages: [{ role: 'assistant', content: 'Main answer' }],
      }),
      chatCall({
        traceId: 'trace-without-usage',
        spanId: 'title-model',
        startMs: 12,
        parentSpanId: 'root',
        inputMessages: titleInput,
        outputMessages: [{ role: 'assistant', content: 'Short title' }],
      }),
    ];

    const snapshot = projectConversationTrace(summary, spans);

    expect(snapshot.messages).toEqual([
      ...mainInput,
      { role: 'assistant', content: 'Main answer' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Orchestration: listConversationTraces
// ---------------------------------------------------------------------------

describe('listConversationTraces (query orchestration)', () => {
  it('pages traces with a stable trace keyset cursor', async () => {
    const summaryQueryService = summaryQuery([
      [row('t-newer', 30, 'conv-1'), row('t-b', 20, 'conv-1'), row('t-a', 20, 'conv-1')],
      [row('t-a', 20, 'conv-1'), row('t-older', 10, 'conv-1')],
    ]);
    const tracePayloadReader = spanReader();

    const first = await listConversationTraces(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      { limit: 2 },
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      limit: 3,
      filters: [
        { type: 'stringOptions', column: 'conversationId', operator: 'any of', value: ['conv-1'] },
      ],
    });
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['t-newer', 't-b'],
      expect.objectContaining({ budget: CONVERSATION_TRACE_PAGE_SPAN_BUDGET }),
    );
    expect(first.traces.map((trace) => trace.trace_id)).toEqual(['t-newer', 't-b']);
    expect(first.pagination).toEqual({
      limit: 2,
      nextCursor: { startedAt: 20, traceId: 't-b' },
      prevCursor: null,
      anchorIndex: null,
      totalTraceCount: null,
    });
    expect(first.traces[0]).toMatchObject({
      content_fidelity: 'summary-only',
      messages: [],
      semantic_spans: [],
    });

    const cursor = first.pagination.nextCursor;
    expect(cursor).not.toBeNull();
    const second = await listConversationTraces(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      cursor ? { limit: 2, cursor } : { limit: 2 },
    );
    expect(summaryQueryService.listTraces).toHaveBeenLastCalledWith(TEST_PROJECT_ID, {
      limit: 3,
      cursor,
      filters: [
        { type: 'stringOptions', column: 'conversationId', operator: 'any of', value: ['conv-1'] },
      ],
    });
    expect(second.traces.map((trace) => trace.trace_id)).toEqual(['t-a', 't-older']);
    expect(second.pagination.nextCursor).toBeNull();
  });

  it('hydrates inference spans and marks the trace full when the reader returns messages', async () => {
    const summaryQueryService = summaryQuery([
      [
        summaryRow({
          trace_id: 'trace-with-messages',
          started_at: 10,
          input_preview: 'x'.repeat(2_000),
        }),
      ],
    ]);
    const spans = [
      chatCall({
        traceId: 'trace-with-messages',
        spanId: 'span-with-messages',
        startMs: 10,
        inputMessages: [{ role: 'user', content: 'hi' }],
        outputMessages: [{ role: 'assistant', content: 'Hello.' }],
      }),
    ];
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([['trace-with-messages', spans]]),
    });

    const page = await listConversationTraces(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
    );

    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['trace-with-messages'],
      expect.objectContaining({ budget: CONVERSATION_TRACE_PAGE_SPAN_BUDGET }),
    );
    expect(page.traces).toHaveLength(1);
    expect(page.traces[0]?.content_fidelity).toBe('full');
    expect(page.traces[0]?.messages).toHaveLength(2);
  });

  describe('anchorTraceId', () => {
    /** Seven traces with distinct started_at values: t1..t7 from oldest to newest. */
    function anchorRows() {
      return [10, 20, 30, 40, 50, 60, 70].map((startedAt, index) =>
        row(`t${index + 1}`, startedAt, 'conv-anchor'),
      );
    }

    const anchorFilter = {
      type: 'stringOptions' as const,
      column: 'conversationId',
      operator: 'any of' as const,
      value: ['conv-anchor'],
    };

    it('returns a page centered on the anchor when it is in the middle of the conversation', async () => {
      const rows = anchorRows();
      const summaryQueryService = summaryQuery([
        [rows[3]],
        [rows[2], rows[1], rows[0]],
        [rows[6], rows[5], rows[4], rows[3], rows[2]],
      ]);
      const tracePayloadReader = spanReader();

      const page = await listConversationTraces(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'conv-anchor',
        { limit: 5, anchorTraceId: 't4' },
      );

      expect(page.traces.map((trace) => trace.trace_id)).toEqual(['t6', 't5', 't4', 't3', 't2']);
      expect(page.pagination.limit).toBe(5);
      expect(page.pagination.anchorIndex).toBe(2);
      // prevCursor points to the newest row in the page (t6); t7 is newer.
      expect(page.pagination.prevCursor).toEqual({ startedAt: 60, traceId: 't6' });
      // nextCursor points to the oldest row in the page (t2); t1 is older.
      expect(page.pagination.nextCursor).toEqual({ startedAt: 20, traceId: 't2' });
      expect(page.pagination.totalTraceCount).toBeNull();
      // Anchor lookup, then the older cursor query, then the newest query; each
      // scoped call carries the conversationId filter.
      expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(3);
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
        limit: 1,
        traceIds: ['t4'],
        filters: [anchorFilter],
      });
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(2, TEST_PROJECT_ID, {
        limit: 6,
        cursor: { startedAt: 40, traceId: 't4' },
        filters: [anchorFilter],
      });
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(3, TEST_PROJECT_ID, {
        limit: 5,
        filters: [anchorFilter],
      });
    });

    it('returns prevCursor null when the anchor is the oldest trace in the conversation', async () => {
      const rows = anchorRows();
      const summaryQueryService = summaryQuery([[rows[0]], [], [...rows].reverse()]);
      const tracePayloadReader = spanReader();

      const page = await listConversationTraces(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'conv-anchor',
        { limit: 50, anchorTraceId: 't1' },
      );

      expect(page.traces.map((trace) => trace.trace_id)).toEqual([
        't7',
        't6',
        't5',
        't4',
        't3',
        't2',
        't1',
      ]);
      expect(page.pagination.anchorIndex).toBe(6);
      expect(page.pagination.prevCursor).toBeNull();
      expect(page.pagination.nextCursor).toBeNull();
      expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(3);
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
        limit: 1,
        traceIds: ['t1'],
        filters: [anchorFilter],
      });
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(2, TEST_PROJECT_ID, {
        limit: 51,
        cursor: { startedAt: 10, traceId: 't1' },
        filters: [anchorFilter],
      });
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(3, TEST_PROJECT_ID, {
        limit: 50,
        filters: [anchorFilter],
      });
    });

    it('throws AnchorTraceNotFoundError when the anchor does not belong to the conversation', async () => {
      const summaryQueryService = summaryQuery([[]]);
      const tracePayloadReader = spanReader();

      await expect(
        listConversationTraces(
          { summaryQueryService, tracePayloadReader },
          TEST_PROJECT_ID,
          'conv-anchor',
          { limit: 5, anchorTraceId: 'does-not-exist' },
        ),
      ).rejects.toBeInstanceOf(AnchorTraceNotFoundError);
      expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(1);
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
        limit: 1,
        traceIds: ['does-not-exist'],
        filters: [anchorFilter],
      });
      expect(tracePayloadReader.listTraceSpansForTraceIds).not.toHaveBeenCalled();
    });

    it('throws AnchorTraceNotFoundError when the anchor belongs to a different conversation', async () => {
      const summaryQueryService = summaryQuery([[]]);
      const tracePayloadReader = spanReader();

      await expect(
        listConversationTraces(
          { summaryQueryService, tracePayloadReader },
          TEST_PROJECT_ID,
          'conv-anchor',
          { limit: 5, anchorTraceId: 't-other-conv' },
        ),
      ).rejects.toBeInstanceOf(AnchorTraceNotFoundError);
      expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(1);
      expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
        limit: 1,
        traceIds: ['t-other-conv'],
        filters: [anchorFilter],
      });
      expect(tracePayloadReader.listTraceSpansForTraceIds).not.toHaveBeenCalled();
    });

    it('keeps non-anchor behaviour unchanged when anchorTraceId is omitted', async () => {
      const rows = anchorRows();
      const summaryQueryService = summaryQuery([[rows[6], rows[5], rows[4], rows[3]]]);
      const tracePayloadReader = spanReader();

      const page = await listConversationTraces(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'conv-anchor',
        { limit: 3 },
      );

      // Descending from the newest, exactly as before.
      expect(page.traces.map((trace) => trace.trace_id)).toEqual(['t7', 't6', 't5']);
      expect(page.pagination).toMatchObject({
        limit: 3,
        nextCursor: { startedAt: 50, traceId: 't5' },
        prevCursor: null,
        anchorIndex: null,
      });
      expect(summaryQueryService.listTraces).toHaveBeenCalledTimes(1);
      expect(summaryQueryService.listTraces).toHaveBeenCalledWith(TEST_PROJECT_ID, {
        limit: 4,
        filters: [anchorFilter],
      });
      expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
        TEST_PROJECT_ID,
        ['t7', 't6', 't5'],
        expect.objectContaining({ budget: CONVERSATION_TRACE_PAGE_SPAN_BUDGET }),
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Orchestration: listConversationTrajectory
// ---------------------------------------------------------------------------

describe('listConversationTrajectory (query orchestration)', () => {
  it('collects the anchor-scoped trace window, hydrates it once, and threads the truncation flag', async () => {
    const anchorRow = row('trace-b', 20, 'conv-multi-trace');
    const olderRow = row('trace-a', 10, 'conv-multi-trace');
    const summaryQueryService = summaryQuery([[anchorRow], [anchorRow, olderRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          'trace-a',
          [
            chatCall({
              traceId: 'trace-a',
              spanId: 'llm-a',
              startMs: 10,
              inputMessages: [{ role: 'user', content: 'turn one' }],
              outputMessages: [{ role: 'assistant', content: 'answer one' }],
            }),
          ],
        ],
        [
          'trace-b',
          [
            chatCall({
              traceId: 'trace-b',
              spanId: 'llm-b1',
              startMs: 20,
              inputMessages: [{ role: 'user', content: 'turn two' }],
              outputMessages: [{ role: 'assistant', content: 'answer two' }],
            }),
          ],
        ],
      ]),
      truncated: true,
    });

    const page = await listConversationTrajectory(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-multi-trace',
      { anchorTraceId: 'trace-b' },
    );

    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(1, TEST_PROJECT_ID, {
      limit: 1,
      traceIds: ['trace-b'],
      filters: [
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['conv-multi-trace'],
        },
      ],
    });
    expect(summaryQueryService.listTraces).toHaveBeenNthCalledWith(
      2,
      TEST_PROJECT_ID,
      expect.objectContaining({
        anchorWindow: {
          startedAt: 20,
          traceId: 'trace-b',
          olderLimit: 50,
          newerLimit: 50,
        },
        filters: [
          {
            type: 'stringOptions',
            column: 'conversationId',
            operator: 'any of',
            value: ['conv-multi-trace'],
          },
        ],
        range: expect.objectContaining({
          startMs: 20 - 30 * 24 * 60 * 60 * 1000,
          endMs: 20 + 30 * 24 * 60 * 60 * 1000,
        }),
      }),
    );
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['trace-a', 'trace-b'],
      expect.objectContaining({
        budget: TRAJECTORY_PAGE_SPAN_BUDGET,
        priorityTraceId: 'trace-b',
      }),
    );
    expect(page.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id)).toEqual(
      ['llm-a', 'llm-b1'],
    );
    expect(page.spansTruncated).toBe(true);
  });

  it('pages a cursor through one anchor-window query without a separate cursor lookup', async () => {
    const cursorRow = row('trace-b', 20, 'conv-1');
    const newerRow = row('trace-c', 30, 'conv-1');
    const summaryQueryService = summaryQuery([[cursorRow, newerRow]]);
    const tracePayloadReader = spanReader({
      spansByTraceId: new Map([
        [
          'trace-b',
          [
            chatCall({
              traceId: 'trace-b',
              spanId: 'llm-b',
              startMs: 20,
              inputMessages: [{ role: 'user', content: 'question b' }],
              outputMessages: [{ role: 'assistant', content: 'answer b' }],
            }),
          ],
        ],
        [
          'trace-c',
          [
            chatCall({
              traceId: 'trace-c',
              spanId: 'llm-c',
              startMs: 30,
              inputMessages: [{ role: 'user', content: 'question c' }],
              outputMessages: [{ role: 'assistant', content: 'answer c' }],
            }),
          ],
        ],
      ]),
    });

    const page = await listConversationTrajectory(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
      {
        limit: 1,
        cursor: { direction: 'after', startedAt: 20, traceId: 'trace-b', spanId: 'llm-b' },
      },
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledOnce();
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        anchorWindow: {
          startedAt: 20,
          traceId: 'trace-b',
          olderLimit: 0,
          newerLimit: 1,
        },
      }),
    );
    expect(page.turns.flatMap((turn) => turn.steps).map((step) => step.model_call.span_id)).toEqual(
      ['llm-c'],
    );
  });

  it('collects the newest window without an anchor and sorts it chronologically for the reader', async () => {
    const summaryQueryService = summaryQuery([
      [row('trace-new', 20, 'conv-1'), row('trace-old', 10, 'conv-1')],
    ]);
    const tracePayloadReader = spanReader();

    await listConversationTrajectory(
      { summaryQueryService, tracePayloadReader },
      TEST_PROJECT_ID,
      'conv-1',
    );

    expect(summaryQueryService.listTraces).toHaveBeenCalledOnce();
    expect(summaryQueryService.listTraces).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      expect.objectContaining({
        filters: [
          {
            type: 'stringOptions',
            column: 'conversationId',
            operator: 'any of',
            value: ['conv-1'],
          },
        ],
      }),
    );
    expect(tracePayloadReader.listTraceSpansForTraceIds).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      ['trace-old', 'trace-new'],
      expect.anything(),
    );
  });

  it('throws AnchorTraceNotFoundError when the anchor trace is absent from the conversation', async () => {
    const summaryQueryService = summaryQuery([[]]);
    const tracePayloadReader = spanReader();

    await expect(
      listConversationTrajectory(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'conv-1',
        { anchorTraceId: 'missing' },
      ),
    ).rejects.toBeInstanceOf(AnchorTraceNotFoundError);
  });

  it('throws InvalidTrajectoryCursorError when the cursor trace is absent from the conversation', async () => {
    const summaryQueryService = summaryQuery([[]]);
    const tracePayloadReader = spanReader();

    await expect(
      listConversationTrajectory(
        { summaryQueryService, tracePayloadReader },
        TEST_PROJECT_ID,
        'conv-1',
        {
          cursor: { direction: 'after', startedAt: 20, traceId: 'missing', spanId: 's-missing' },
        },
      ),
    ).rejects.toBeInstanceOf(InvalidTrajectoryCursorError);
  });
});
