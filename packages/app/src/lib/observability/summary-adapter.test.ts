import { describe, expect, it } from 'vitest';
import type { TraceOverviewSummary } from '@provon/observability/trace/overview';
import type { ConversationTraceSnapshot } from '@provon/observability/conversation/trace-snapshot';
import type { TraceListItem } from '$lib/api/observability-read-model';
import { traceListItemAdapter } from './summary-adapter';

describe('trace summary view models', () => {
  it('uses one UI contract for overview and conversation trace summaries', () => {
    const overviewSummary = traceListItemAdapter.fromOverview(traceOverviewSummary());
    const snapshotSummary = traceListItemAdapter.fromConversationTrace(conversationTrace());

    expect(sharedTraceSummaryFields(overviewSummary)).toEqual({
      traceId: 'trace_1',
      rootSpanName: 'turn 1 orchestrate',
      startedAt: 1,
      durationMs: 20,
      status: 'error',
      spanCount: 2,
      errorSpanCount: 1,
      totalCost: 0.25,
      environments: ['staging'],
      types: ['inference'],
      models: ['gpt-test'],
      providers: ['openai'],
    });
    expect(overviewSummary.inputPreview).toBe('hello');
    expect(overviewSummary.outputPreview).toBe('world');
    expect(sharedTraceSummaryFields(snapshotSummary)).toEqual(
      sharedTraceSummaryFields(overviewSummary),
    );
  });
});

function sharedTraceSummaryFields(summary: TraceListItem) {
  return {
    traceId: summary.traceId,
    rootSpanName: summary.rootSpanName,
    startedAt: summary.startedAt,
    durationMs: summary.durationMs,
    status: summary.status,
    spanCount: summary.spanCount,
    errorSpanCount: summary.errorSpanCount,
    totalCost: summary.totalCost,
    environments: summary.environments,
    types: summary.types,
    models: summary.models,
    providers: summary.providers,
  };
}

function traceOverviewSummary(): TraceOverviewSummary {
  return {
    traceId: 'trace_1',
    rootSpanId: 'span_1',
    rootSpanName: 'turn 1 orchestrate',
    startMs: 1,
    endMs: 21,
    durationMs: 20,
    spanCount: 2,
    errorSpanCount: 1,
    totalCostUsd: 0.25,
    environment: 'staging',
    modelId: 'gpt-test',
    providerName: 'openai',
    spanType: 'inference',
    userId: null,
    conversationId: null,
    inputPreview: 'hello',
    outputPreview: 'world',
  };
}

function conversationTrace(): ConversationTraceSnapshot {
  return {
    trace_id: 'trace_1',
    root_span_id: 'span_1',
    root_span_name: 'turn 1 orchestrate',
    status: 'error',
    started_at: 1,
    finished_at: 21,
    latency_ms: 20,
    span_count: 2,
    error_span_count: 1,
    input_tokens: 3,
    output_tokens: 5,
    total_tokens: 8,
    total_cost_usd: 0.25,
    user: null,
    conversation_id: null,
    environments: ['staging'],
    span_types: ['inference'],
    models: ['gpt-test'],
    providers: ['openai'],
    content_fidelity: 'full',
    messages: [],
    input_preview: 'hello input',
    output_preview: 'hello output',
    system_instructions: null,
    tool_definitions: null,
    semantic_spans: [],
    error_types: ['runtime_error'],
  };
}
