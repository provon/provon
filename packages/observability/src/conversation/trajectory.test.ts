import { describe, expect, it } from 'vitest';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import {
  conversationTrajectoriesFromRecords,
  conversationTrajectoriesFromSpans,
  type ConversationTrajectoryRecord,
} from './trajectory-projection.js';

describe('conversationTrajectoriesFromSpans', () => {
  it('recovers structured tool evidence from raw spans when warehouse previews are absent', () => {
    const [trajectory] = conversationTrajectoriesFromRecords([
      {
        conversation_id: 'conversation-tool-error',
        trace_id: 'trace-tool-error',
        span_id: 'tool-error',
        parent_span_id: null,
        step_index: 1,
        kind: 'tool_call',
        title: 'lookup_order',
        status: 'ERROR',
        is_error: true,
        started_at: 1_000,
        finished_at: 1_010,
        latency_ms: 10,
        operation_name: 'execute_tool',
        agent_id: null,
        agent_name: null,
        workflow_name: null,
        model: null,
        tool_name: 'lookup_order',
        data_source_id: null,
        input_preview: null,
        output_preview: null,
        raw_span_json: JSON.stringify({
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': 'lookup_order',
            'gen_ai.tool.call.arguments': JSON.stringify({ order_id: 'AB-123' }),
            'gen_ai.tool.call.result': JSON.stringify({
              error: 'database unavailable',
              status: 503,
            }),
          },
        }),
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        total_steps: 1,
      },
    ]);
    const event = trajectory?.events.find((event) => event.kind === 'span');
    expect(event?.content.text).toBe('{"error":"database unavailable","status":503}');
    expect(event?.content.blocks).toEqual([
      { type: 'text', content: '{"error":"database unavailable","status":503}' },
    ]);
    expect(event?.genAi.tool.callArguments).toEqual({ order_id: 'AB-123' });
    expect(event?.status).toBe('error');
  });
  it('projects OTel spans into the conversation fact shape used by diagnostics', () => {
    const spans = [
      normalizeTelemetrySpan({
        trace_id: 'trace-1',
        span_id: 'span-input',
        user_id: 'user-1',
        name: 'chat input',
        start_ms: 1_000,
        end_ms: 1_010,
        status: 'OK',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.conversation.id': 'conversation-1',
          'gen_ai.input.messages': [
            { role: 'user', parts: [{ type: 'text', content: 'Fix the failing test.' }] },
          ],
          'gen_ai.usage.input_tokens': 12,
        },
      }),
      normalizeTelemetrySpan({
        trace_id: 'trace-1',
        span_id: 'span-output',
        parent_span_id: 'span-input',
        name: 'chat output',
        start_ms: 1_020,
        end_ms: 1_040,
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.conversation.id': 'conversation-1',
          'gen_ai.output.messages': [
            {
              role: 'assistant',
              parts: [{ type: 'text', content: 'Fixed and verified with the test suite.' }],
            },
          ],
          'gen_ai.usage.output_tokens': 8,
        },
      }),
    ];

    const trajectories = conversationTrajectoriesFromSpans(spans);

    expect(trajectories).toHaveLength(1);
    expect(trajectories[0]).toMatchObject({
      conversationId: 'conversation-1',
      traceIds: ['trace-1'],
      startedAt: 1_000,
      finishedAt: 1_040,
      goal: { text: 'Fix the failing test.' },
      terminal: {
        state: 'completed',
        finalAnswer: { text: 'Fixed and verified with the test suite.' },
      },
      feedback: [],
      coverage: {
        sampledEventCount: 2,
        totalEventCount: 2,
        omittedEventCount: 0,
      },
      totals: {
        traceCount: 1,
        inputTokens: 12,
        outputTokens: 8,
      },
    });
    expect(trajectories[0]?.events.map((event) => event.kind)).toEqual([
      'input_message',
      'span',
      'span',
      'output_message',
    ]);
    expect(trajectories[0]?.events[0]?.metadata).toMatchObject({
      userId: 'user-1',
    });
  });

  it('falls back to trace identity when a span has no conversation id', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-without-conversation',
      span_id: 'span-1',
      name: 'agent task',
      start_ms: 2_000,
      end_ms: 2_010,
      attributes: {},
    });

    expect(conversationTrajectoriesFromSpans([span])[0]?.conversationId).toBe(
      'trace-without-conversation',
    );
  });

  it('projects user feedback without changing the recovered terminal state', () => {
    const spans = [
      normalizeTelemetrySpan({
        trace_id: 'trace-answer',
        span_id: 'span-answer',
        name: 'initial answer',
        start_ms: 1_000,
        end_ms: 1_010,
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.conversation.id': 'conversation-feedback',
          'gen_ai.response.id': 'response-wrong',
          'gen_ai.input.messages': [{ role: 'user', content: 'What is the latest version?' }],
          'gen_ai.output.messages': [{ role: 'assistant', content: '1.0.0' }],
        },
      }),
      normalizeTelemetrySpan({
        trace_id: 'trace-feedback',
        span_id: 'span-feedback',
        name: 'user feedback',
        start_ms: 1_020,
        end_ms: 1_021,
        attributes: {
          'gen_ai.conversation.id': 'conversation-feedback',
          'gen_ai.evaluation.name': 'user_feedback',
          'gen_ai.evaluation.score.label': 'incorrect',
          'gen_ai.evaluation.explanation': 'That version is outdated.',
          'gen_ai.response.id': 'response-wrong',
        },
      }),
      normalizeTelemetrySpan({
        trace_id: 'trace-correction',
        span_id: 'span-correction',
        name: 'corrected answer',
        start_ms: 1_030,
        end_ms: 1_040,
        status: 'OK',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.conversation.id': 'conversation-feedback',
          'gen_ai.response.id': 'response-correct',
          'gen_ai.output.messages': [{ role: 'assistant', content: '1.1.0' }],
        },
      }),
    ];

    const [trajectory] = conversationTrajectoriesFromSpans(spans);

    expect(trajectory?.feedback).toEqual([
      expect.objectContaining({
        verdict: 'incorrect',
        targetResponseId: 'response-wrong',
        comment: 'That version is outdated.',
        sequence: 1,
        source: expect.objectContaining({
          traceId: 'trace-feedback',
          spanId: 'span-feedback',
        }),
      }),
    ]);
    // Two unstamped trace roots in one conversation: we cannot prove which root
    // bounds the whole conversation, so the terminal state stays conservative
    // `unknown` even though a correct final answer was observed.
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer: { text: '1.1.0' },
    });
  });

  it('ignores evaluation labels that are not structured user feedback', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-evaluation',
      span_id: 'span-evaluation',
      name: 'evaluation',
      start_ms: 1,
      end_ms: 2,
      attributes: {
        'gen_ai.conversation.id': 'conversation-evaluation',
        'gen_ai.evaluation.name': 'quality_score',
        'gen_ai.evaluation.score.label': 'incorrect',
        'gen_ai.response.id': 'response-1',
      },
    });

    expect(conversationTrajectoriesFromSpans([span])[0]?.feedback).toEqual([]);
  });

  it('does not infer failure from assistant prose when the boundary span is OK', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-prose-fail',
      span_id: 'span-root',
      name: 'agent task',
      start_ms: 1_000,
      end_ms: 1_010,
      status: 'OK',
      attributes: {
        'gen_ai.conversation.id': 'conversation-prose-fail',
        'gen_ai.output.messages': [
          { role: 'assistant', content: "I'm sorry, I was unable to complete this. It failed." },
        ],
      },
    });

    const [trajectory] = conversationTrajectoriesFromSpans([span]);

    // Machine status OK wins over failure wording: prose is not a terminal signal.
    expect(trajectory?.terminal).toMatchObject({
      state: 'completed',
      finalAnswer: { text: "I'm sorry, I was unable to complete this. It failed." },
    });
  });

  it('does not infer completion from assistant prose when the boundary span is ERROR', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-prose-ok',
      span_id: 'span-root',
      name: 'agent task',
      start_ms: 1_000,
      end_ms: 1_010,
      status: 'ERROR',
      attributes: {
        'gen_ai.conversation.id': 'conversation-prose-ok',
        'error.type': 'runtime_exception',
        'gen_ai.output.messages': [
          { role: 'assistant', content: 'Done! All fixed and verified successfully.' },
        ],
      },
    });

    const [trajectory] = conversationTrajectoriesFromSpans([span]);

    // Machine ERROR wins over success wording: prose is not a terminal signal.
    expect(trajectory?.terminal).toMatchObject({
      state: 'failed',
      finalAnswer: { text: 'Done! All fixed and verified successfully.' },
    });
  });

  it('reports unknown when no machine-readable terminal signal exists, even with an answer', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-unset',
      span_id: 'span-root',
      name: 'agent task',
      start_ms: 1_000,
      end_ms: 1_010,
      // status intentionally left UNSET (the OTel default)
      attributes: {
        'gen_ai.conversation.id': 'conversation-unset',
        'gen_ai.output.messages': [{ role: 'assistant', content: 'Here is the result.' }],
      },
    });

    const [trajectory] = conversationTrajectoriesFromSpans([span]);

    // An assistant answer on a span with no OK/ERROR signal is not evidence of
    // completion: do NOT default to completed.
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      finalAnswer: { text: 'Here is the result.' },
    });
  });

  it('reports unknown (not no_terminal_answer) when work happened but no assistant answer was observed', () => {
    const span = normalizeTelemetrySpan({
      trace_id: 'trace-no-answer',
      span_id: 'span-root',
      name: 'agent task',
      start_ms: 1_000,
      end_ms: 1_010,
      status: 'OK',
      attributes: {
        'gen_ai.conversation.id': 'conversation-no-answer',
        'gen_ai.input.messages': [{ role: 'user', content: 'Do the thing.' }],
      },
    });

    const [trajectory] = conversationTrajectoriesFromSpans([span]);

    // The fact layer never publishes no_terminal_answer; a root OK without an
    // observed assistant answer is not enough to claim completion.
    expect(trajectory?.terminal).toMatchObject({ state: 'unknown', finalAnswer: null });
  });

  it('does not promote a child span OK to completed when there is no authoritative root boundary', () => {
    const spans = [
      normalizeTelemetrySpan({
        trace_id: 'trace-noroot',
        span_id: 'span-child-1',
        parent_span_id: 'span-root-missing',
        name: 'step one',
        start_ms: 1_000,
        end_ms: 1_010,
        status: 'OK',
        attributes: {
          'gen_ai.conversation.id': 'conversation-noroot',
          'gen_ai.input.messages': [{ role: 'user', content: 'Do the thing.' }],
        },
      }),
      normalizeTelemetrySpan({
        trace_id: 'trace-noroot',
        span_id: 'span-child-2',
        parent_span_id: 'span-root-missing',
        name: 'step two',
        start_ms: 1_020,
        end_ms: 1_030,
        status: 'OK',
        attributes: {
          'gen_ai.conversation.id': 'conversation-noroot',
          'gen_ai.output.messages': [{ role: 'assistant', content: 'Here is the result.' }],
        },
      }),
    ];

    const [trajectory] = conversationTrajectoriesFromSpans(spans);

    // No sampled span is a root (all have parents): a child span's OK is not an
    // authoritative conversation boundary, so completion must not be claimed.
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      finalAnswer: { text: 'Here is the result.' },
    });
  });

  it('does not project completed when the sampled tail was omitted', () => {
    const records: ConversationTrajectoryRecord[] = [
      {
        conversation_id: 'conversation-tail',
        trace_id: 'trace-tail',
        span_id: 's-root',
        parent_span_id: null,
        step_index: 1,
        kind: 'reasoning',
        title: 'agent task',
        status: 'OK',
        is_error: false,
        started_at: 1_000,
        finished_at: 1_010,
        latency_ms: 10,
        operation_name: null,
        agent_id: null,
        agent_name: null,
        workflow_name: null,
        model: null,
        tool_name: null,
        data_source_id: null,
        input_preview: 'Do the thing.',
        output_preview: 'I think I am almost done.',
        raw_span_json: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        total_steps: 5,
      },
    ];

    const [trajectory] = conversationTrajectoriesFromRecords(records);

    // 5 spans declared but only the first sampled: the real terminal event was
    // dropped, so the surviving OK root must NOT read as completed.
    expect(trajectory?.terminal.state).toBe('unknown');
    expect(trajectory?.coverage.risk).toMatchObject({
      omittedFinalAnswer: true,
      omittedError: true,
      omittedVerification: true,
    });
  });

  it('flags a hidden tool result when a gap follows an observed tool call', () => {
    const records: ConversationTrajectoryRecord[] = [
      {
        conversation_id: 'conversation-gap',
        trace_id: 'trace-gap',
        span_id: 's-tool',
        parent_span_id: null,
        step_index: 1,
        kind: 'tool_call',
        title: 'read_file',
        status: 'OK',
        is_error: false,
        started_at: 1_000,
        finished_at: 1_010,
        latency_ms: 10,
        operation_name: null,
        agent_id: null,
        agent_name: null,
        workflow_name: null,
        model: null,
        tool_name: 'read_file',
        data_source_id: null,
        input_preview: 'read the file',
        output_preview: null,
        raw_span_json: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        total_steps: 4,
      },
      {
        conversation_id: 'conversation-gap',
        trace_id: 'trace-gap',
        span_id: 's-tail',
        parent_span_id: null,
        step_index: 4,
        kind: 'reasoning',
        title: 'agent task',
        status: 'OK',
        is_error: false,
        started_at: 1_030,
        finished_at: 1_040,
        latency_ms: 10,
        operation_name: null,
        agent_id: null,
        agent_name: null,
        workflow_name: null,
        model: null,
        tool_name: null,
        data_source_id: null,
        input_preview: null,
        output_preview: 'Here is the result.',
        raw_span_json: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        total_steps: 4,
      },
    ];

    const [trajectory] = conversationTrajectoriesFromRecords(records);

    // Gap [1,2] sits right after the observed tool call: its result/mutation may
    // be hidden. The tail itself is fully observed (seq 3 == total-1), but ANY
    // gap still blocks the fact layer from claiming completion/failure.
    expect(trajectory?.coverage.risk).toMatchObject({
      omittedToolResult: true,
      omittedMutation: true,
      omittedFinalAnswer: false,
    });
    expect(trajectory?.terminal.state).toBe('unknown');
  });
});

describe('completion mode projection', () => {
  const CONTRACT_ATTR = 'provon.conversation.completion_contract';

  function root(id: string, status: 'OK' | 'ERROR', extraAttributes: Record<string, unknown> = {}) {
    return normalizeTelemetrySpan({
      trace_id: 'trace-1',
      span_id: id,
      parent_span_id: null,
      name: 'conversation root',
      start_ms: 1_000,
      end_ms: 1_010,
      status,
      attributes: {
        'gen_ai.conversation.id': 'conversation-1',
        ...extraAttributes,
      },
    });
  }

  function assistantChild(parent: string, text: string, startMs = 1_020) {
    return normalizeTelemetrySpan({
      trace_id: 'trace-1',
      span_id: `${parent}:out`,
      parent_span_id: parent,
      name: 'assistant reply',
      start_ms: startMs,
      end_ms: startMs + 10,
      status: 'OK',
      attributes: {
        'gen_ai.conversation.id': 'conversation-1',
        'gen_ai.operation.name': 'chat',
        'gen_ai.output.messages': [{ role: 'assistant', content: text }],
      },
    });
  }

  it('coverage gap => mode unknown, run not authoritatively ended', () => {
    const [trajectory] = conversationTrajectoriesFromRecords([
      {
        conversation_id: 'conversation-gap',
        trace_id: 'trace-gap',
        span_id: 's-root',
        parent_span_id: null,
        step_index: 1,
        kind: 'reasoning',
        title: 'agent task',
        status: 'OK',
        is_error: false,
        started_at: 1_000,
        finished_at: 1_010,
        latency_ms: 10,
        operation_name: null,
        agent_id: null,
        agent_name: null,
        workflow_name: null,
        model: null,
        tool_name: null,
        data_source_id: null,
        input_preview: 'Do the thing.',
        output_preview: 'Working...',
        raw_span_json: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        total_steps: 5,
      },
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
    });
  });

  it('no root span => mode unknown, run not authoritatively ended', () => {
    const spans = [
      normalizeTelemetrySpan({
        trace_id: 'trace-1',
        span_id: 'child-1',
        parent_span_id: 'imaginary-root',
        name: 'step one',
        start_ms: 1_000,
        end_ms: 1_010,
        status: 'OK',
        attributes: { 'gen_ai.conversation.id': 'conversation-1' },
      }),
    ];
    const [trajectory] = conversationTrajectoriesFromSpans(spans);
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
    });
  });

  it('root error => failed, contract stays whatever was explicitly declared', () => {
    const [trajectory] = conversationTrajectoriesFromSpans([
      root('r1', 'ERROR', { [CONTRACT_ATTR]: 'final-message' }),
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'failed',
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
  });

  it('root OK + final answer => completed, but mode is NOT inferred as either', () => {
    const [trajectory] = conversationTrajectoriesFromSpans([
      root('r1', 'OK'),
      assistantChild('r1', 'Here is the answer.'),
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'completed',
      // No attribute on the root => the contract remains unknown, even though a
      // final answer was observed. Presence of an answer never promotes it.
      completionMode: 'unknown',
      authoritativeRunEnded: true,
    });
  });

  it('root OK, no final answer, root stamped final-message => unknown state, final-message contract, run ended', () => {
    const [trajectory] = conversationTrajectoriesFromSpans([
      root('r1', 'OK', { [CONTRACT_ATTR]: 'final-message' }),
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
  });

  it('root UNSET contract + answer => completed, contract stays unknown (never inferred)', () => {
    // Root carries NO completion_contract attribute but a final answer is observed.
    // The state may be completed, yet the contract must remain unknown.
    const [trajectory] = conversationTrajectoriesFromSpans([
      root('r1', 'OK'),
      assistantChild('r1', 'Done.'),
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'completed',
      completionMode: 'unknown',
      authoritativeRunEnded: true,
    });
  });

  it('illegal contract attribute value collapses to unknown', () => {
    const [trajectory] = conversationTrajectoriesFromSpans([
      root('r1', 'OK', { [CONTRACT_ATTR]: 'some-invalid-value' }),
    ]);
    expect(trajectory?.terminal).toMatchObject({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: true,
    });
  });
});
