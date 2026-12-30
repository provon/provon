import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '$lib/api/client';
import type { TraceDetailSubjectWire } from '$lib/api/traces';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';
import { createTraceDetailSession } from './detail-session.svelte';

function spanSummary(traceId: string, spanId: string): TraceSpanSummary {
  return {
    traceId,
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: 'INTERNAL',
    startMs: 10,
    endMs: 20,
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
    conversationId: 'claude-code:sess-1',
  };
}

function runSubject(): TraceDetailSubjectWire {
  return {
    conversationId: 'claude-code:sess-1',
    hasExplicitConversation: true,
    anchor: { traceId: 'trace-shared', spanId: null },
    trace: {
      traceId: 'trace-shared',
      rootSpanId: null,
      rootSpanName: 'Claude Code session',
      startMs: 10,
      endMs: 20,
      durationMs: 10,
      spanCount: 1,
      errorSpanCount: 0,
      totalCostUsd: null,
      environment: null,
      modelId: null,
      providerName: null,
      spanType: 'chat',
      userId: null,
      conversationId: 'claude-code:sess-1',
      inputPreview: null,
      outputPreview: null,
    },
    traceGroups: [
      {
        traceId: 'trace-shared',
        rootSpanId: null,
        rootSpanName: 'Claude Code session',
        startedAt: 10,
        turnNumber: 1,
      },
    ],
    spanSummaries: [spanSummary('trace-shared', 'span-run-2')],
    totalSpanCount: 1,
    turns: [],
    trajectoryPagination: { limit: 100, prevCursor: null, nextCursor: null },
    spanDetails: [],
    hasMoreTraces: false,
    spansTruncated: false,
    taskIds: ['task-1'],
  };
}

describe('createTraceDetailSession task run subject', () => {
  it('loads run telemetry from the task run endpoint and never narrows to a single trace', async () => {
    const get = vi.fn(async () => ({ subject: runSubject() }));
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openTaskRun({ taskId: 'task-1', runId: 'run-2' });

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[0]).toBe('/tasks/task-1/runs/run-2/trace');
    expect(session.subject).not.toBeNull();
    expect(session.conversationId).toBe('claude-code:sess-1');
    expect(session.spanSummaries.map((span) => span.spanId)).toEqual(['span-run-2']);
    expect(session.subject?.taskIds).toEqual(['task-1']);

    await session.loadView('tree');
    expect(get).toHaveBeenCalledTimes(1);
    expect(session.spanSummaries.map((span) => span.spanId)).toEqual(['span-run-2']);
  });

  it('leaves subject null without an error when no spans have been ingested yet', async () => {
    const get = vi.fn(async () => ({ subject: null }));
    const session = createTraceDetailSession({ get } as unknown as ApiClient);

    await session.openTaskRun({ taskId: 'task-1', runId: 'run-pending' });

    expect(session.subject).toBeNull();
    expect(session.subjectError).toBeNull();
    expect(session.loadingSubject).toBe(false);
  });
});
