import type { TraceListItem } from '$lib/api/observability-read-model';

/**
 * Minimal trace list item so the shared trace drawer can hydrate a
 * conversation trajectory by its conversation id without a trace row.
 */
export function conversationTraceStub(
  conversationId: string,
  traceId: string | null,
  startedAt: number,
): TraceListItem {
  return {
    key: conversationId,
    traceId: traceId ?? conversationId,
    rootSpanId: null,
    rootSpanName: 'Conversation',
    startedAt,
    durationMs: null,
    status: 'unknown',
    spanCount: 0,
    errorSpanCount: 0,
    totalCost: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    environments: [],
    types: [],
    models: [],
    providers: [],
    agents: [],
    workflows: [],
    guardrailRules: [],
    userId: null,
    userHash: null,
    conversationId,
    inputPreview: null,
    outputPreview: null,
    firstIngestedAt: null,
    lastIngestedAt: null,
    updatedAt: null,
  };
}
