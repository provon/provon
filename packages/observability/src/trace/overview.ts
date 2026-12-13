import type { OTelSpan } from '@provon/telemetry-schema';

/**
 * UI-safe trace overview metadata.
 *
 * These types are intentionally free of persistence or runtime concerns so they
 * can be consumed from browser code via `@provon/observability/trace/overview`.
 */

export interface TraceOverviewOptions {
  signal?: AbortSignal;
  spanCursor?: string | null;
  spanLimit?: number;
}

export interface TraceOverviewSummary {
  traceId: string;
  rootSpanId: string | null;
  rootSpanName: string | null;
  startMs: number;
  endMs: number;
  durationMs: number;
  spanCount: number;
  errorSpanCount: number;
  totalCostUsd: number | null;
  environment: string | null;
  modelId: string | null;
  providerName: string | null;
  spanType: string | null;
  userId: string | null;
  conversationId: string | null;
  /**
   * Trace-anchored I/O previews selected by the shared trace IO rule (last
   * meaningful user message / last meaningful assistant reply), capped to the
   * preview retention budget. They answer "what did the user ask and what did
   * they get back" even when the root workflow span carries no payload of its
   * own; the full reply stays on the terminal model span.
   */
  inputPreview: string | null;
  outputPreview: string | null;
}

/**
 * Lightweight span node for the trace Tree pane.
 *
 * It carries only what the tree renders — identity, hierarchy, timing, status,
 * token and cost metadata. Input/output payloads are deliberately absent: they
 * can be megabytes per span and are not needed to draw the forest. A selected
 * node's full input/output is loaded on demand through the span endpoint.
 */
export interface TraceSpanSummary {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: OTelSpan['kind'];
  startMs: number;
  endMs: number;
  status: OTelSpan['status'];
  inputCostUsd: number | null;
  outputCostUsd: number | null;
  reasoningOutputCostUsd: number | null;
  cacheCreationInputCostUsd: number | null;
  cacheReadInputCostUsd: number | null;
  totalCostUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  environment: string | null;
  modelId: string | null;
  providerName: string | null;
  spanType: string | null;
  userId: string | null;
  conversationId: string | null;
}

export interface TraceOverview {
  summary: TraceOverviewSummary | null;
  spanSummaries: TraceSpanSummary[];
  spanLimit?: number | null;
  nextSpanCursor?: string | null;
  hasMoreSpans?: boolean;
  totalSpanCount?: number;
}

/**
 * Build UI-safe span summaries from a set of OTel spans.
 *
 * This is the projection used by the Workbench trace tree. It never
 * copies span input/output payloads, so hydrating every span of a large trace
 * or conversation stays small regardless of payload size.
 */
export function buildTraceSpanSummaries(spans: readonly OTelSpan[]): TraceSpanSummary[] {
  return spans.map((span) => ({
    traceId: span.trace_id,
    spanId: span.span_id,
    parentSpanId: span.parent_span_id,
    name: span.name,
    kind: span.kind,
    startMs: span.start_ms,
    endMs: span.end_ms,
    status: span.status,
    inputCostUsd:
      finiteNumber(span.gen_ai?.cost.input_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.input.usd',
        'gen_ai.usage.cost.input',
        'gen_ai.cost.input',
      ]),
    outputCostUsd:
      finiteNumber(span.gen_ai?.cost.output_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.output.usd',
        'gen_ai.usage.cost.output',
        'gen_ai.cost.output',
      ]),
    reasoningOutputCostUsd:
      finiteNumber(span.gen_ai?.cost.reasoning_output_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.reasoning_output.usd',
        'gen_ai.usage.cost.reasoning_output',
        'gen_ai.cost.reasoning_output',
      ]),
    cacheCreationInputCostUsd:
      finiteNumber(span.gen_ai?.cost.cache_creation_input_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.cache_creation.input.usd',
        'gen_ai.usage.cost.cache_creation_input',
        'gen_ai.cost.cache_creation_input',
      ]),
    cacheReadInputCostUsd:
      finiteNumber(span.gen_ai?.cost.cache_read_input_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.cache_read.input.usd',
        'gen_ai.usage.cost.cache_read_input',
        'gen_ai.cost.cache_read_input',
      ]),
    totalCostUsd:
      finiteNumber(span.gen_ai?.cost.total_cost_usd) ??
      numberAttribute(span, [
        'gen_ai.cost.total.usd',
        'gen_ai.cost.total_cost_usd',
        'gen_ai.usage.cost.total',
        'gen_ai.cost.total',
        'cost_usd',
      ]),
    inputTokens: numberAttribute(span, ['gen_ai.usage.input_tokens']),
    outputTokens: numberAttribute(span, ['gen_ai.usage.output_tokens']),
    reasoningOutputTokens: numberAttribute(span, ['gen_ai.usage.reasoning.output_tokens']),
    cacheCreationInputTokens: numberAttribute(span, ['gen_ai.usage.cache_creation.input_tokens']),
    cacheReadInputTokens: numberAttribute(span, ['gen_ai.usage.cache_read.input_tokens']),
    environment: stringAttribute(span, [
      'deployment.environment.name',
      'deployment.environment',
      'environment',
    ]),
    modelId: stringAttribute(span, ['gen_ai.response.model', 'gen_ai.request.model', 'model']),
    providerName: stringAttribute(span, ['gen_ai.provider.name']),
    spanType: stringAttribute(span, ['gen_ai.operation.name', 'span.type']),
    userId: span.user_id,
    conversationId: span.conversation_id,
  }));
}

function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numberAttribute(span: OTelSpan, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = span.attributes[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function stringAttribute(span: OTelSpan, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = span.attributes[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}
