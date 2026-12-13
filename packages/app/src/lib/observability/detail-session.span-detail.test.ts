import { describe, expect, it, vi } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { ApiClient } from '$lib/api/client';
import type { TraceDetailSubjectWire } from '$lib/api/traces';
import { createTraceDetailSession } from './detail-session.svelte';

function span(traceId: string, spanId: string): OTelSpan {
  return {
    user_id: null,
    conversation_id: 'conv-1',
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: null,
    name: spanId,
    kind: 'INTERNAL',
    start_ms: 10,
    end_ms: 11,
    status: 'OK',
    attributes: { 'gen_ai.operation.name': 'chat' },
    resource_attributes: {},
    scope_name: null,
    events: [],
  };
}

function spanSummary(traceId: string, spanId: string, startMs: number) {
  return {
    traceId,
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: 'INTERNAL' as const,
    startMs,
    endMs: startMs + 1,
    status: 'OK' as const,
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    totalCostUsd: 0,
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    environment: null,
    modelId: null,
    providerName: null,
    spanType: null,
    userId: null,
    conversationId: 'conv-1',
  };
}

function subjectWithDetails(): TraceDetailSubjectWire {
  return {
    conversationId: 'conv-1',
    hasExplicitConversation: true,
    anchor: { traceId: 'trace-1', spanId: null },
    trace: {
      traceId: 'trace-1',
      rootSpanId: null,
      rootSpanName: 'root',
      startMs: 10,
      endMs: 11,
      durationMs: 1,
      spanCount: 2,
      errorSpanCount: 0,
      totalCostUsd: 0,
      environment: null,
      modelId: null,
      providerName: null,
      spanType: null,
      userId: null,
      conversationId: 'conv-1',
      inputPreview: null,
      outputPreview: null,
    },
    traceGroups: [],
    spanSummaries: [spanSummary('trace-1', 'span-1', 10), spanSummary('trace-1', 'span-2', 20)],
    totalSpanCount: 2,
    turns: [],
    trajectoryPagination: { limit: 10, prevCursor: null, nextCursor: null },
    spanDetails: [span('trace-1', 'span-1')],
    hasMoreTraces: false,
    spansTruncated: false,
  };
}

describe('trace detail session span reuse', () => {
  it('reuses subject span details before falling back to getSpan', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(subjectWithDetails())
      .mockResolvedValueOnce(span('trace-1', 'span-2'));
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openTrace({ traceId: 'trace-1' }, 'trajectory');
    session.selectSpan('span-1', 'trace-1');

    expect(get.mock.calls.map(([path]) => path)).toEqual(['/traces/trace-1/detail']);
    expect(session.selectedSpan?.span_id).toBe('span-1');

    session.selectSpan('span-2', 'trace-1');
    await Promise.resolve();

    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith(
      '/traces/trace-1/spans/span-2',
      { startedAt: 20 },
      expect.objectContaining({ signal: expect.anything() }),
    );
  });
});
