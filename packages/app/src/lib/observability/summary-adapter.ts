import type { TraceOverviewSummary } from '@provon/observability/trace/overview';
import type {
  ConversationTraceSnapshot,
  TraceStatus,
} from '@provon/observability/conversation/trace-snapshot';
import type { TraceListItem } from '$lib/api/observability-read-model';

interface TraceListItemSeed {
  key: string;
  traceId: string | null;
  rootSpanId?: string | null;
  rootSpanName: string;
  startedAt: number;
  durationMs: number | null;
  status: TraceStatus;
  spanCount: number;
  errorSpanCount: number;
  totalCost?: number;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  environments?: readonly string[];
  types?: readonly string[];
  models?: readonly string[];
  providers?: readonly string[];
  agents?: readonly string[];
  workflows?: readonly string[];
  userId?: string | null;
  userHash?: string | null;
  conversationId?: string | null;
  inputPreview?: string | null;
  outputPreview?: string | null;
  firstIngestedAt?: number | null;
  lastIngestedAt?: number | null;
  updatedAt?: number | null;
}

interface SpanSummaryTraceListItemInput {
  traceId: string | null;
  rootSpanName: string;
  environment: string | null;
  startedAt: number;
  spanCount: number;
  errorSpanCount: number;
  durationMs: number | null;
  modelId?: string | null;
  provider?: string | null;
  spanType?: string | null;
}

export const traceListItemAdapter = {
  fromOverview(summary: TraceOverviewSummary): TraceListItem {
    return buildTraceListItem({
      key: summary.traceId,
      traceId: summary.traceId,
      rootSpanId: summary.rootSpanId,
      rootSpanName: summary.rootSpanName ?? summary.traceId,
      startedAt: summary.startMs,
      durationMs: summary.durationMs,
      status: summary.errorSpanCount > 0 ? 'error' : 'ok',
      spanCount: summary.spanCount,
      errorSpanCount: summary.errorSpanCount,
      totalCost: summary.totalCostUsd ?? 0,
      environments: summary.environment ? [summary.environment] : [],
      types: summary.spanType ? [summary.spanType] : [],
      models: summary.modelId ? [summary.modelId] : [],
      providers: summary.providerName ? [summary.providerName] : [],
      userId: summary.userId,
      conversationId: summary.conversationId,
      inputPreview: summary.inputPreview ?? null,
      outputPreview: summary.outputPreview ?? null,
    });
  },

  fromConversationTrace(trace: ConversationTraceSnapshot): TraceListItem {
    return buildTraceListItem(seedFromConversationTrace(trace));
  },

  fromSpanSummaries(input: SpanSummaryTraceListItemInput): TraceListItem {
    return buildTraceListItem({
      key: input.traceId ?? 'unlinked',
      traceId: input.traceId,
      rootSpanName: input.rootSpanName,
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      status: input.errorSpanCount > 0 ? 'error' : 'ok',
      spanCount: input.spanCount,
      errorSpanCount: input.errorSpanCount,
      environments: input.environment ? [input.environment] : [],
      types: [input.spanType ?? 'trace'],
      models: input.modelId ? [input.modelId] : [],
      providers: input.provider ? [input.provider] : [],
    });
  },
};

function buildTraceListItem(seed: TraceListItemSeed): TraceListItem {
  return {
    key: seed.key,
    traceId: seed.traceId,
    rootSpanId: seed.rootSpanId ?? null,
    rootSpanName: seed.rootSpanName,
    startedAt: seed.startedAt,
    durationMs: seed.durationMs,
    status: seed.status,
    spanCount: seed.spanCount,
    errorSpanCount: seed.errorSpanCount,
    totalCost: seed.totalCost ?? 0,
    totalTokens: seed.totalTokens ?? 0,
    inputTokens: seed.inputTokens ?? 0,
    outputTokens: seed.outputTokens ?? 0,
    reasoningOutputTokens: seed.reasoningOutputTokens ?? 0,
    cacheCreationInputTokens: seed.cacheCreationInputTokens ?? 0,
    cacheReadInputTokens: seed.cacheReadInputTokens ?? 0,
    environments: unique(seed.environments ?? []),
    types: unique(seed.types ?? []),
    models: unique(seed.models ?? []),
    providers: unique(seed.providers ?? []),
    agents: unique(seed.agents ?? []),
    workflows: unique(seed.workflows ?? []),
    guardrailRules: [],
    userId: seed.userId ?? null,
    userHash: seed.userHash ?? null,
    conversationId: seed.conversationId ?? null,
    inputPreview: seed.inputPreview ?? null,
    outputPreview: seed.outputPreview ?? null,
    firstIngestedAt: seed.firstIngestedAt ?? null,
    lastIngestedAt: seed.lastIngestedAt ?? null,
    updatedAt: seed.updatedAt ?? null,
  };
}

function seedFromConversationTrace(trace: ConversationTraceSnapshot): TraceListItemSeed {
  return {
    key: trace.trace_id,
    traceId: trace.trace_id,
    rootSpanId: trace.root_span_id,
    rootSpanName: trace.root_span_name,
    startedAt: trace.started_at,
    durationMs: trace.latency_ms,
    status: trace.status,
    spanCount: trace.span_count,
    errorSpanCount: trace.error_span_count,
    totalCost: trace.total_cost_usd,
    totalTokens: trace.total_tokens,
    inputTokens: trace.input_tokens,
    outputTokens: trace.output_tokens,
    environments: trace.environments,
    types: trace.span_types,
    models: trace.models,
    providers: trace.providers,
    userId: trace.user?.id ?? null,
    userHash: trace.user?.hash ?? null,
    conversationId: trace.conversation_id,
    inputPreview: trace.input_preview,
    outputPreview: trace.output_preview,
  };
}

function unique(values: readonly string[]): string[] {
  return sortedValues(values.filter((value) => value.length > 0));
}

function sortedValues(values: Iterable<string>): string[] {
  return [...new Set(values)]
    .filter((value) => value.length > 0)
    .sort((a, b) => a.localeCompare(b));
}
