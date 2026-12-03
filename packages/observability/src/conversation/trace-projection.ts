import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import type { TraceSummary } from '../trace-summary/query-service.js';
import { buildTraceSemanticProjection } from '../trace/semantic-projection.js';
import type { TraceSemanticStep } from '../trace/semantic-projection.js';
import { continuationInputDelta, isMessagePrefix } from './message-continuity.js';
import type {
  ConversationTraceSnapshot,
  ConversationTraceSpanSummary,
  InferenceCallSnapshot,
  TraceStatus,
} from './trace-snapshot.js';

/**
 * Project the foreground Agent model-call chain for one trace.
 * Independent LLM branches such as title generation stay available in the Tree
 * view but are not part of the user-visible Trajectory.
 */
export function projectForegroundInferenceCalls(
  traceId: string,
  spans: readonly OTelSpan[],
): InferenceCallSnapshot[] {
  const semantic = buildTraceSemanticProjection({
    spans,
    traceId,
    fidelity: spans.length > 0 ? 'full' : 'summary',
  });
  return foregroundInferenceChain(inferenceCallSnapshots(semantic.steps, traceId, spans));
}

export function projectConversationTrace(
  summary: TraceSummary,
  spans: readonly OTelSpan[],
): ConversationTraceSnapshot {
  const semantic = buildTraceSemanticProjection({
    spans,
    traceId: summary.trace_id,
    fidelity: spans.length > 0 ? 'full' : 'summary',
  });
  const inferenceCalls = inferenceCallSnapshots(semantic.steps, summary.trace_id, spans);
  const messages = projectForegroundTranscript(inferenceCalls);
  const foreground = foregroundInferenceChain(inferenceCalls);
  const firstInference = foreground[0];
  const lastInference = foreground.at(-1);
  const hasFullContent = inferenceCalls.length > 0;

  return {
    trace_id: summary.trace_id,
    root_span_id: summary.root_span_id,
    root_span_name: summary.root_span_name,
    status: summary.error_span_count > 0 ? 'error' : summary.status === 'OK' ? 'ok' : 'unknown',
    started_at: summary.started_at,
    finished_at: summary.finished_at,
    latency_ms: summary.duration_ms,
    span_count: summary.span_count,
    error_span_count: summary.error_span_count,
    input_tokens: summary.input_tokens,
    output_tokens: summary.output_tokens,
    total_tokens: summary.total_tokens,
    total_cost_usd: summary.total_cost_usd,
    user: summary.user_id
      ? {
          id: summary.user_id,
          email: null,
          full_name: null,
          hash: summary.user_hash,
          name: null,
          roles: null,
        }
      : null,
    conversation_id: summary.conversation_id,
    environments: summary.environments,
    span_types: summary.types,
    models: summary.models,
    providers: summary.providers,
    content_fidelity: hasFullContent ? 'full' : 'summary-only',
    messages,
    input_preview: firstInference
      ? messagesPreview(
          firstInference.input_messages.filter((message) => messageRole(message) !== 'assistant'),
        )
      : summary.input_preview,
    output_preview: lastInference
      ? messagesPreview(
          lastInference.output_messages
            .filter((message) => messageRole(message) === 'assistant')
            .slice(-1),
        )
      : summary.output_preview,
    system_instructions:
      semantic.steps.find((step) => step.context.system_instructions !== null)?.context
        .system_instructions ?? null,
    tool_definitions:
      semantic.steps.find((step) => step.context.tool_definitions !== null)?.context
        .tool_definitions ?? null,
    semantic_spans: semantic.steps.map(toSpanSummary),
    error_types: summary.error_span_count > 0 ? ['ERROR'] : [],
  };
}

function inferenceCallSnapshots(
  steps: readonly TraceSemanticStep[],
  traceId: string,
  spans: readonly OTelSpan[],
): InferenceCallSnapshot[] {
  const inferenceSteps = steps
    .filter((step) => step.kind === 'model_call')
    .sort(compareStepsChronologically);
  const parentById = new Map(spans.map((span) => [span.span_id, span.parent_span_id]));

  return inferenceSteps.map((step, index) => {
    const branchRootId = step.parent_span_id ?? step.span_id;
    const nextInferenceInBranch = inferenceSteps
      .slice(index + 1)
      .find((candidate) => (candidate.parent_span_id ?? candidate.span_id) === branchRootId);
    const operations = steps.filter((candidate) => {
      if (candidate.span_id === step.span_id || candidate.kind === 'model_call') return false;
      if (isDescendantOf(candidate.span_id, step.span_id, parentById)) return true;
      return (
        candidate.started_at >= step.started_at &&
        (nextInferenceInBranch === undefined ||
          candidate.started_at < nextInferenceInBranch.started_at) &&
        isDescendantOf(candidate.span_id, branchRootId, parentById)
      );
    });

    return buildInferenceCallSnapshot(traceId, step, operations);
  });
}

function buildInferenceCallSnapshot(
  traceId: string,
  inferenceStep: TraceSemanticStep,
  operations: readonly TraceSemanticStep[],
): InferenceCallSnapshot {
  const inputTokens = inferenceStep.input_tokens ?? 0;
  const outputTokens = inferenceStep.output_tokens ?? 0;
  return {
    trace_id: traceId,
    span_id: inferenceStep.span_id,
    parent_span_id: inferenceStep.parent_span_id,
    operation_name: inferenceStep.operation_name,
    status: stepStatus(inferenceStep),
    started_at: inferenceStep.started_at,
    finished_at: inferenceStep.finished_at,
    latency_ms: inferenceStep.latency_ms,
    model: inferenceStep.model_id,
    provider: inferenceStep.provider,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
    total_cost_usd: inferenceStep.cost_usd ?? 0,
    input_messages: messagesFromValue(inferenceStep.context.input_messages),
    output_messages: messagesFromValue(inferenceStep.context.output_messages),
    operations: operations.map(toSpanSummary),
  };
}

/**
 * Trace overview still needs a compact human-readable transcript. This is a
 * presentation projection only; it never determines which model calls
 * belong to the Trajectory read model.
 */
function projectForegroundTranscript(
  inferenceCalls: readonly InferenceCallSnapshot[],
): JsonValue[] {
  const chain = foregroundInferenceChain(inferenceCalls);
  const messages: JsonValue[] = [];
  let previous: InferenceCallSnapshot | null = null;
  for (const inference of chain) {
    messages.push(...(previous ? inputDelta(previous, inference) : inference.input_messages));
    messages.push(...inference.output_messages);
    previous = inference;
  }
  return messages;
}

function foregroundInferenceChain(
  inferenceCalls: readonly InferenceCallSnapshot[],
): InferenceCallSnapshot[] {
  if (inferenceCalls.length === 0) return [];
  const terminal = [...inferenceCalls].sort(compareInferenceRichness)[0];
  if (!terminal) return [];
  return inferenceCalls
    .filter((inference) => belongsToTranscript(inference, terminal))
    .sort(
      (left, right) =>
        left.input_messages.length - right.input_messages.length ||
        left.started_at - right.started_at ||
        left.span_id.localeCompare(right.span_id),
    );
}

function compareInferenceRichness(
  left: InferenceCallSnapshot,
  right: InferenceCallSnapshot,
): number {
  return (
    userMessageCount(right.input_messages) - userMessageCount(left.input_messages) ||
    right.input_messages.length - left.input_messages.length ||
    right.input_tokens - left.input_tokens ||
    jsonSize(right.input_messages) - jsonSize(left.input_messages) ||
    right.started_at - left.started_at ||
    right.span_id.localeCompare(left.span_id)
  );
}

function belongsToTranscript(
  inference: InferenceCallSnapshot,
  terminal: InferenceCallSnapshot,
): boolean {
  if (inference.span_id === terminal.span_id) return true;
  if (!isMessagePrefix(inference.input_messages, terminal.input_messages)) return false;
  return (
    inference.output_messages.length === 0 ||
    continuationInputDelta(
      inference.input_messages,
      inference.output_messages,
      terminal.input_messages,
    ) !== null
  );
}

function inputDelta(previous: InferenceCallSnapshot, current: InferenceCallSnapshot): JsonValue[] {
  return (
    continuationInputDelta(
      previous.input_messages,
      previous.output_messages,
      current.input_messages,
    ) ?? current.input_messages
  );
}

function compareStepsChronologically(left: TraceSemanticStep, right: TraceSemanticStep): number {
  return (
    left.started_at - right.started_at ||
    left.display_index - right.display_index ||
    left.span_id.localeCompare(right.span_id)
  );
}

function userMessageCount(messages: readonly JsonValue[]): number {
  return messages.filter((message) => messageRole(message) === 'user').length;
}

function stepStatus(step: TraceSemanticStep): TraceStatus {
  if (step.is_error) return 'error';
  if (step.status === 'OK') return 'ok';
  return 'unknown';
}

function toSpanSummary(step: TraceSemanticStep): ConversationTraceSpanSummary {
  return {
    span_id: step.span_id,
    parent_span_id: step.parent_span_id,
    name: step.title,
    status: step.status,
    started_at: step.started_at,
    finished_at: step.finished_at,
    latency_ms: step.latency_ms,
    span_type: step.span_type,
    operation_name: step.operation_name,
    agent_id: step.agent_id,
    agent_name: step.agent_name,
    workflow_name: step.workflow_name,
    model_id: step.model_id,
    provider: step.provider,
    tool_name: step.tool_name,
    tool_call_id: step.tool_call_id,
    tool_call_arguments: step.tool_call_arguments,
    tool_call_result: step.tool_call_result,
  };
}

function messagesPreview(messages: readonly JsonValue[]): string | null {
  const text = messages.map(messageText).filter(Boolean).join('\n').trim();
  return text || null;
}

function messageRole(message: JsonValue): string | null {
  return isMessageLike(message) && typeof message['role'] === 'string'
    ? message['role'].toLowerCase()
    : null;
}

function messageText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(messageText).filter(Boolean).join('\n');
  if (typeof value['content'] === 'string') return value['content'];
  if (Array.isArray(value['content']))
    return value['content'].map(messageText).filter(Boolean).join('\n');
  if (Array.isArray(value['parts']))
    return value['parts'].map(messageText).filter(Boolean).join('\n');
  return typeof value['text'] === 'string' ? value['text'] : '';
}

function jsonSize(value: JsonValue): number {
  return JSON.stringify(value).length;
}

function isDescendantOf(
  spanId: string,
  ancestorId: string,
  parentById: ReadonlyMap<string, string | null>,
): boolean {
  let currentId: string | null | undefined = spanId;
  const seen = new Set<string>();
  while (currentId && !seen.has(currentId)) {
    if (currentId === ancestorId) return true;
    seen.add(currentId);
    currentId = parentById.get(currentId);
  }
  return false;
}

function messagesFromValue(value: JsonValue | null): JsonValue[] {
  if (value === null) return [];
  return Array.isArray(value) ? [...value] : [value];
}

function isMessageLike(value: JsonValue): value is Record<string, JsonValue> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    ('role' in value || 'content' in value || 'parts' in value)
  );
}
