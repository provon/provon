/**
 * Pure projection from a trace's spans to its `TraceSummary` read model.
 *
 * This is the derivation semantics for trace summaries. The
 * materialized store implementation uses the equivalent SQL for performance,
 * but this function makes the derivation explicit, testable, and reusable for
 * in-memory stores and unit tests.
 */

import type { OTelSpan } from '@provon/telemetry-schema';
import { guardrailHitsFromSpans } from '../guardrails/hits.js';
import { totalTokensFromOtelUsage } from '../token-usage.js';
import { traceIoPreview, type TraceIoRole } from './io-preview.js';
import type { TraceIoSummaryFields, TraceSummary } from './read-model.js';

const WORKFLOW_RUNTIME_SCOPE = 'provon.workflow';

export interface BuildTraceSummaryOptions {
  /** Spans belonging to a single trace. */
  readonly spans: readonly OTelSpan[];
  /** Optional trace id; defaults to the trace_id of the first span. */
  readonly traceId?: string;
  /**
   * Optional ingestion timestamp per span. Defaults to `span.start_ms`, which
   * is the best approximation available from the OTLP contract alone.
   */
  readonly ingestedAtMs?: (span: OTelSpan) => number | null | undefined;
}

/**
 * Build a `TraceSummary` from the spans of one trace.
 *
 * Returns `null` when no spans remain after filtering out workflow-runtime
 * scaffolding spans.
 */
export function buildTraceSummary(options: BuildTraceSummaryOptions): TraceSummary | null {
  const spans = options.spans.filter((span) => span.scope_name !== WORKFLOW_RUNTIME_SCOPE);
  if (spans.length === 0) return null;

  const traceId = options.traceId ?? spans[0]!.trace_id;
  const spanIds = new Set(spans.map((span) => span.span_id));

  const rootSpan = spans.find((span) => {
    const parent = span.parent_span_id;
    return !parent || !spanIds.has(parent);
  });

  // Boundaries use least/greatest across both start and end so that a span
  // with inverted timestamps (end < start) cannot shrink the trace window,
  // and an in-progress span whose end is absent still extends the upper bound
  // via its start.
  const minStartMs = Math.min(...spans.map((span) => span.start_ms));
  const minEndMs = Math.min(...spans.map((span) => span.end_ms));
  const maxStartMs = Math.max(...spans.map((span) => span.start_ms));
  const maxEndMs = Math.max(...spans.map((span) => span.end_ms));

  const startMs = Math.min(minStartMs, minEndMs);
  const endMs = Math.max(maxStartMs, maxEndMs);
  const durationMs = endMs >= startMs ? endMs - startMs : null;

  const inputTokens = sum(spans.map(spanInputTokens));
  const outputTokens = sum(spans.map(spanOutputTokens));

  const ingestedAtMs = options.ingestedAtMs ?? ((span: OTelSpan) => span.start_ms);
  const ingestedTimes = spans
    .map(ingestedAtMs)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const firstIngestedAt = ingestedTimes.length > 0 ? Math.min(...ingestedTimes) : startMs;
  const lastIngestedAt = ingestedTimes.length > 0 ? Math.max(...ingestedTimes) : endMs;

  return {
    trace_id: traceId,
    root_span_id: rootSpan?.span_id ?? null,
    root_span_name: rootSpan?.name ?? spans[0]!.name,
    root_span_started_at: rootSpan?.start_ms ?? startMs,
    started_at: startMs,
    finished_at: endMs,
    duration_ms: durationMs,
    span_count: spans.length,
    error_span_count: spans.filter(
      (span) => span.status === 'ERROR' || spanErrorType(span) !== null,
    ).length,
    status: spans.some((span) => span.status === 'ERROR' || spanErrorType(span) !== null)
      ? 'ERROR'
      : 'OK',
    user_id: firstNonEmpty(spans.map((span) => span.user_id)) ?? null,
    user_hash: firstNonEmpty(spans.map((span) => span.user?.hash)) ?? null,
    conversation_id: firstNonEmpty(spans.map((span) => span.conversation_id)) ?? null,
    environments: distinct(spans.map((span) => spanEnvironment(span) ?? 'default')),
    types: distinctOrFallback(spans.map(spanType), 'trace'),
    models: distinctOrFallback(
      spans.map((span) => spanResponseModel(span) ?? spanRequestModel(span)),
      'unknown',
    ),
    providers: distinct(spans.map(spanProvider).filter((value): value is string => value !== null)),
    agents: distinct(
      spans
        .map((span) => spanAgentName(span) ?? spanAgentId(span))
        .filter((value): value is string => value !== null),
    ),
    workflows: distinct(
      spans.map(spanWorkflowName).filter((value): value is string => value !== null),
    ),
    guardrail_hits: guardrailHitsFromSpans(spans),
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    reasoning_output_tokens: sum(spans.map(spanReasoningOutputTokens)),
    cache_creation_input_tokens: sum(spans.map(spanCacheCreationInputTokens)),
    cache_read_input_tokens: sum(spans.map(spanCacheReadInputTokens)),
    total_tokens: totalTokensFromOtelUsage({
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    }),
    total_cost_usd: sum(spans.map(spanTotalCostUsd)),
    ...traceIoFields(spans),
    first_ingested_at: firstIngestedAt,
    last_ingested_at: lastIngestedAt,
    updated_at: lastIngestedAt,
  };
}

/**
 * Build a `TraceSummary` for each trace present in `spans`.
 *
 * Spans are grouped by `trace_id` and then projected per trace. Traces with no
 * non-workflow spans are omitted.
 */
export function buildTraceSummaries(options: {
  readonly spans: readonly OTelSpan[];
  readonly ingestedAtMs?: (span: OTelSpan) => number | null | undefined;
}): TraceSummary[] {
  const byTrace = new Map<string, OTelSpan[]>();
  for (const span of options.spans) {
    const list = byTrace.get(span.trace_id);
    if (list) list.push(span);
    else byTrace.set(span.trace_id, [span]);
  }
  const summaries: TraceSummary[] = [];
  for (const [traceId, traceSpans] of byTrace) {
    const summary = buildTraceSummary({
      spans: traceSpans,
      traceId,
      ingestedAtMs: options.ingestedAtMs,
    });
    if (summary) summaries.push(summary);
  }
  return summaries;
}

function spanEnvironment(span: OTelSpan): string | null {
  return stringAttribute(span, [
    'deployment.environment.name',
    'deployment.environment',
    'environment',
  ]);
}

function spanType(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  const operationName =
    stringValue(genAi?.operation_name) ?? stringAttribute(span, ['gen_ai.operation.name']);
  return (
    stringValue(genAi?.span_type) ??
    genAISpanTypeFromOperation(operationName) ??
    stringAttribute(span, ['span.type'])
  );
}

function spanRequestModel(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return (
    stringValue(genAi?.request?.model) ?? stringAttribute(span, ['gen_ai.request.model', 'model'])
  );
}

function spanResponseModel(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return (
    stringValue(genAi?.response?.model) ?? stringAttribute(span, ['gen_ai.response.model', 'model'])
  );
}

function spanProvider(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return stringValue(genAi?.provider_name) ?? stringAttribute(span, ['gen_ai.provider.name']);
}

function spanAgentId(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return stringValue(genAi?.agent?.id) ?? stringAttribute(span, ['gen_ai.agent.id']);
}

function spanAgentName(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return (
    stringValue(genAi?.agent?.name) ??
    stringAttribute(span, ['gen_ai.agent.name', 'provon.subagent.name'])
  );
}

function spanWorkflowName(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return stringValue(genAi?.workflow?.name) ?? stringAttribute(span, ['gen_ai.workflow.name']);
}

function spanErrorType(span: OTelSpan): string | null {
  const genAi = span.gen_ai;
  return stringValue(genAi?.error_type) ?? stringAttribute(span, ['error.type']);
}

function spanInputTokens(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.usage?.input_tokens) ??
    numberAttribute(span, ['gen_ai.usage.input_tokens']) ??
    0
  );
}

function spanOutputTokens(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.usage?.output_tokens) ??
    numberAttribute(span, ['gen_ai.usage.output_tokens']) ??
    0
  );
}

function spanReasoningOutputTokens(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.usage?.reasoning_output_tokens) ??
    numberAttribute(span, ['gen_ai.usage.reasoning.output_tokens']) ??
    0
  );
}

function spanCacheCreationInputTokens(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.usage?.cache_creation_input_tokens) ??
    numberAttribute(span, ['gen_ai.usage.cache_creation.input_tokens']) ??
    0
  );
}

function spanCacheReadInputTokens(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.usage?.cache_read_input_tokens) ??
    numberAttribute(span, ['gen_ai.usage.cache_read.input_tokens']) ??
    0
  );
}

function spanTotalCostUsd(span: OTelSpan): number {
  const genAi = span.gen_ai;
  return (
    numberValue(genAi?.cost?.total_cost_usd) ??
    numberAttribute(span, ['gen_ai.cost.total_cost_usd']) ??
    0
  );
}

/**
 * Resolve the trace's Input and Output from its spans.
 *
 * Mirrors the SQL anchor in `@provon/telemetry-store`: each span is reduced to
 * its last meaningful message, then the newest span carrying one wins. Both
 * sides anchor to the newest span so they describe the same turn.
 */
function traceIoFields(spans: readonly OTelSpan[]): TraceIoSummaryFields {
  const newestFirst = [...spans].sort(
    (left, right) => right.end_ms - left.end_ms || right.span_id.localeCompare(left.span_id),
  );

  return {
    input_preview: anchoredPreview(newestFirst, 'user', spanInputValues),
    output_preview: anchoredPreview(newestFirst, 'assistant', spanOutputValues),
  };
}

function anchoredPreview(
  newestFirst: readonly OTelSpan[],
  role: TraceIoRole,
  values: (span: OTelSpan) => readonly unknown[],
): string | null {
  for (const span of newestFirst) {
    const preview = traceIoPreview(role, values(span));
    if (preview) return preview;
  }
  return null;
}

function spanInputValues(span: OTelSpan): readonly unknown[] {
  return [
    span.gen_ai?.content?.input_messages,
    span.attributes['gen_ai.input.messages'],
    span.attributes['gen_ai.request.prompt'],
    span.attributes['gen_ai.prompt'],
    span.attributes['input'],
  ];
}

function spanOutputValues(span: OTelSpan): readonly unknown[] {
  return [
    span.gen_ai?.content?.output_messages,
    span.attributes['gen_ai.output.messages'],
    span.attributes['gen_ai.response.completion'],
    span.attributes['gen_ai.completion'],
    span.attributes['output'],
  ];
}

function stringAttribute(span: OTelSpan, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = span.attributes[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function numberAttribute(span: OTelSpan, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = span.attributes[key];
    const parsed = numberValue(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function firstNonEmpty(values: readonly (string | null | undefined)[]): string | null {
  return (
    values.find((value): value is string => typeof value === 'string' && value.trim() !== '') ??
    null
  );
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}

function distinctOrFallback(
  values: readonly (string | null | undefined)[],
  fallback: string,
): string[] {
  const present = distinct(values.filter((value): value is string => typeof value === 'string'));
  return present.length > 0 ? present : [fallback];
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function genAISpanTypeFromOperation(operationName: string | null): string | null {
  switch (operationName) {
    case 'embeddings':
      return 'embeddings';
    case 'retrieval':
      return 'retrieval';
    case 'execute_tool':
      return 'execute_tool';
    case 'create_agent':
    case 'invoke_agent':
      return 'invoke_agent';
    case 'invoke_workflow':
      return 'invoke_workflow';
    case 'chat':
    case 'completion':
    case 'generate_content':
    case 'generate_text':
    case 'inference':
    case 'messages':
    case 'responses':
      return 'inference';
    default:
      return null;
  }
}
