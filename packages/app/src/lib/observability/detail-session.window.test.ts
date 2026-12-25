import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '$lib/api/client';
import type { TraceDetailSubjectWire } from '$lib/api/traces';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { ConversationTrajectoryTurn } from '@provon/observability/conversation/trajectory-read-model';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';
import { createTraceDetailSession } from './detail-session.svelte';

function span(traceId: string, spanId: string, startMs: number): TraceSpanSummary {
  return {
    traceId,
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: 'INTERNAL',
    startMs,
    endMs: startMs + 1,
    status: 'OK',
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    totalCostUsd: null,
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    environment: null,
    modelId: null,
    providerName: null,
    spanType: 'chat',
    userId: null,
    conversationId: 'conv-1',
  };
}

function turn(traceId: string, spanId: string, startMs: number): ConversationTrajectoryTurn {
  return {
    turn_number: 1,
    steps: [
      {
        step_number: 1,
        model_call: {
          trace_id: traceId,
          span_id: spanId,
          parent_span_id: null,
          operation_name: 'chat',
          status: 'OK',
          started_at: startMs,
          finished_at: startMs + 1,
          latency_ms: 1,
          provider: null,
          model_id: null,
          input_tokens: null,
          output_tokens: null,
          total_tokens: null,
          total_cost_usd: null,
        },
        content_ref: { currentSpan: { traceId, spanId }, previousSpan: null },
        operations: [],
        input_messages: [],
        output_messages: [],
      },
    ],
  };
}

function subject(): TraceDetailSubjectWire {
  return {
    conversationId: 'conv-1',
    hasExplicitConversation: true,
    anchor: { traceId: 'trace-2', spanId: null },
    trace: {
      traceId: 'trace-2',
      rootSpanId: 'span-2',
      rootSpanName: 'span-2',
      startMs: 20,
      endMs: 21,
      durationMs: 1,
      spanCount: 1,
      errorSpanCount: 0,
      totalCostUsd: null,
      environment: null,
      modelId: null,
      providerName: null,
      spanType: 'chat',
      userId: null,
      conversationId: 'conv-1',
      inputPreview: null,
      outputPreview: null,
    },
    traceGroups: [
      {
        traceId: 'trace-2',
        rootSpanId: 'span-2',
        rootSpanName: 'span-2',
        startedAt: 20,
        turnNumber: 1,
      },
    ],
    spanSummaries: [span('trace-2', 'span-2', 20)],
    totalSpanCount: 1,
    turns: [turn('trace-2', 'span-2', 20)],
    trajectoryPagination: { limit: 25, prevCursor: 'before', nextCursor: null },
    spanDetails: [],
    hasMoreTraces: true,
    spansTruncated: false,
  };
}

describe('trace detail session evidence window', () => {
  it('loads only the anchor tree until the user requests the conversation', async () => {
    const window = subject();
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        summary: window.trace,
        spanSummaries: window.spanSummaries,
        totalSpanCount: 2,
        nextSpanCursor: '20\tspan-2',
      })
      .mockResolvedValueOnce({
        summary: window.trace,
        spanSummaries: [span('trace-2', 'span-3', 22)],
        totalSpanCount: 2,
        nextSpanCursor: null,
      })
      .mockResolvedValueOnce({
        ...window,
        spanSummaries: [span('trace-1', 'span-1', 10), ...window.spanSummaries],
      });
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openTrace({ traceId: 'trace-2' }, 'tree');
    expect(get.mock.calls.map(([path]) => path)).toEqual(['/traces/trace-2']);
    expect(session.spanSummaries.map(({ spanId }) => spanId)).toEqual(['span-2']);
    expect(session.turns).toEqual([]);
    expect(session.treeHasMoreSpans).toBe(true);

    await session.loadMoreTreeSpans();
    expect(session.spanSummaries.map(({ spanId }) => spanId)).toEqual(['span-2', 'span-3']);
    expect(get).toHaveBeenLastCalledWith(
      '/traces/trace-2',
      { limit: 200, cursor: '20\tspan-2' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(session.treeHasMoreSpans).toBe(false);

    await session.loadView('trajectory');
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/traces/trace-2',
      '/traces/trace-2',
      '/traces/trace-2/detail',
    ]);
    expect(session.spanSummaries.map(({ spanId }) => spanId)).toEqual([
      'span-1',
      'span-2',
      'span-3',
    ]);
    await session.loadView('trajectory');
    await session.loadView('tree');
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('loads trajectory directly and ignores a tree request from an earlier open', async () => {
    const previous = Promise.withResolvers<unknown>();
    const get = vi.fn().mockReturnValueOnce(previous.promise).mockResolvedValueOnce(subject());
    const session = createTraceDetailSession({ get } as unknown as ApiClient);
    const pending = session.openTrace({ traceId: 'previous' }, 'tree');
    await session.openTrace({ traceId: 'trace-2' }, 'trajectory');
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/traces/previous',
      '/traces/trace-2/detail',
    ]);
    expect(get.mock.calls[0]?.[2]?.signal.aborted).toBe(true);
    previous.resolve({ summary: { ...subject().trace, traceId: 'previous' }, spanSummaries: [] });
    await pending;
    expect(session.trace?.traceId).toBe('trace-2');
  });

  it('makes the tree available while a deep-linked span is still loading', async () => {
    const pendingSpan = Promise.withResolvers<never>();
    const window = subject();
    const get = vi
      .fn()
      .mockResolvedValueOnce({ summary: window.trace, spanSummaries: window.spanSummaries })
      .mockReturnValueOnce(pendingSpan.promise);
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openTrace({ traceId: 'trace-2', anchorSpanId: 'span-2' }, 'tree');
    expect(session.loadingSubject).toBe(false);
    expect(session.spanSummaries.map(({ spanId }) => spanId)).toEqual(['span-2']);
    expect(session.loadingSelectedSpan).toBe(true);
    expect(get.mock.calls.map(([path]) => path)).toEqual([
      '/traces/trace-2',
      '/traces/trace-2/spans/span-2',
    ]);

    pendingSpan.reject(new Error('Span unavailable.'));
    await Promise.resolve();
    expect(session.selectedSpanError).toBe('Span unavailable.');
    expect(session.subjectError).toBeNull();
    expect(session.spanSummaries).toHaveLength(1);
  });

  it('merges a trajectory page into Tree and Trajectory by stable ids', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(subject())
      .mockResolvedValueOnce({
        turns: [turn('trace-1', 'span-1', 10), turn('trace-2', 'span-2', 20)],
        traceGroups: [
          {
            traceId: 'trace-1',
            rootSpanId: 'span-1',
            rootSpanName: 'span-1',
            startedAt: 10,
            turnNumber: 1,
          },
          {
            traceId: 'trace-2',
            rootSpanId: 'span-2',
            rootSpanName: 'span-2',
            startedAt: 20,
            turnNumber: 2,
          },
        ],
        spanSummaries: [span('trace-1', 'span-1', 10), span('trace-2', 'span-2', 20)],
        totalSpanCount: 2,
        spansTruncated: true,
        pagination: { limit: 25, prevCursor: null, nextCursor: 'after' },
      });
    const session = createTraceDetailSession({ get } as unknown as ApiClient);
    await session.openTrace({ traceId: 'trace-2' }, 'trajectory');

    await session.loadTrajectoryPage('before', 'prev');

    expect(session.turns.map((item) => item.steps[0]?.model_call.span_id)).toEqual([
      'span-1',
      'span-2',
    ]);
    expect(session.turns.map((item) => item.turn_number)).toEqual([1, 2]);
    expect(session.spanSummaries.map((item) => item.spanId)).toEqual(['span-1', 'span-2']);
    expect(session.traceGroups.map((item) => item.traceId)).toEqual(['trace-1', 'trace-2']);
    expect(session.totalSpanCount).toBe(2);
    expect(session.spansTruncated).toBe(true);
    expect(session.trajectoryPrevCursor).toBeNull();
  });

  it('opens a conversation-scoped detail session from the conversation id', async () => {
    const anchorSpan: OTelSpan = {
      user_id: null,
      conversation_id: 'conv-1',
      trace_id: 'trace-2',
      span_id: 'span-2',
      parent_span_id: null,
      name: 'span-2',
      kind: 'INTERNAL',
      start_ms: 20,
      end_ms: 21,
      status: 'OK',
      attributes: {},
      resource_attributes: {},
      scope_name: null,
      events: [],
    };
    const window = { ...subject(), spanDetails: [anchorSpan] };
    const get = vi.fn().mockResolvedValueOnce(window);
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openConversation(
      { conversationId: 'conv-1', anchorSpanId: 'span-2', anchorTraceId: 'trace-2' },
      'tree',
    );

    expect(get).toHaveBeenCalledOnce();
    expect(get.mock.calls[0]?.[0]).toBe('/conversations/conv-1/detail');
    expect(get.mock.calls[0]?.[1]).toMatchObject({
      anchorSpanId: 'span-2',
      anchorTraceId: 'trace-2',
      trajectoryLimit: 10,
    });
    expect(session.conversationId).toBe('conv-1');
    expect(session.trace?.traceId).toBe('trace-2');
    expect(session.turns).toHaveLength(1);
    expect(session.selectedSpan?.span_id).toBe('span-2');
    expect(session.loadingSubject).toBe(false);
  });
});
