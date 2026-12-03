import { toJsonValue, type JsonValue, type OTelSpan } from '@provon/telemetry-schema';

/**
 * Semantic projection of the GenAI-relevant spans inside one trace.
 *
 * This is a derived view, not the trace's fact model. A full projection is
 * built from stored span payloads; a summary projection is built from hot
 * columns and may omit messages, tool payloads, and model parameters.
 */

export type TraceSemanticStepKind =
  | 'model_call'
  | 'tool_execution'
  | 'agent_invocation'
  | 'workflow_invocation'
  | 'retrieval'
  | 'embeddings'
  | 'other';

export type TraceSemanticProjectionFidelity = 'full' | 'summary';

export interface TraceSemanticModelParams {
  model: string | null;
  temperature: number | null;
  top_p: number | null;
  top_k: number | null;
  max_tokens: number | null;
  frequency_penalty: number | null;
  presence_penalty: number | null;
  stop_sequences: string[] | null;
  seed: number | null;
}

export interface TraceSemanticStepContext {
  system_instructions: JsonValue | null;
  input_messages: JsonValue | null;
  output_messages: JsonValue | null;
  tool_definitions: JsonValue | null;
}

export interface TraceSemanticStep {
  span_id: string;
  parent_span_id: string | null;
  semantic_depth: number;
  display_index: number;
  kind: TraceSemanticStepKind;
  span_type: string | null;
  operation_name: string | null;
  title: string;
  subtitle: string | null;
  status: string;
  is_error: boolean;
  error_type: string | null;
  finish_reasons: string[] | null;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  model_id: string | null;
  provider: string | null;
  agent_id: string | null;
  agent_name: string | null;
  workflow_name: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  tool_call_arguments: JsonValue | null;
  tool_call_result: JsonValue | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  cost_usd: number | null;
  /** Recorded input/prompt tokens for this model call. */
  prompt_tokens: number | null;
  input_preview: string | null;
  output_preview: string | null;
  context: TraceSemanticStepContext;
  model_params: TraceSemanticModelParams;
}

export interface TraceSemanticPromptTokenPoint {
  series_index: number;
  span_id: string;
  title: string;
  prompt_tokens: number;
}

export interface TraceSemanticProjection {
  trace_id: string | null;
  fidelity: TraceSemanticProjectionFidelity;
  steps: TraceSemanticStep[];
  step_count: number;
  model_call_count: number;
  tool_execution_count: number;
  agent_invocation_count: number;
  error_step_count: number;
  summed_tokens: number;
  summed_cost_usd: number;
  max_prompt_tokens: number | null;
  prompt_token_series: TraceSemanticPromptTokenPoint[];
}

interface SemanticTreeNode {
  span: OTelSpan;
  children: SemanticTreeNode[];
}

export function buildTraceSemanticProjection(input: {
  spans: readonly OTelSpan[];
  traceId?: string;
  fidelity?: TraceSemanticProjectionFidelity;
}): TraceSemanticProjection {
  const semantic = input.spans.filter(isSemanticSpan);

  const byId = new Map<string, SemanticTreeNode>();
  for (const span of semantic) {
    if (!span.span_id) continue;
    byId.set(span.span_id, { span, children: [] });
  }
  const roots: SemanticTreeNode[] = [];
  for (const node of byId.values()) {
    const parentId = node.span.parent_span_id;
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const ordered: { span: OTelSpan; depth: number }[] = [];
  const visit = (node: SemanticTreeNode, depth: number): void => {
    node.children.sort((a, b) => a.span.start_ms - b.span.start_ms);
    ordered.push({ span: node.span, depth });
    for (const child of node.children) visit(child, depth + 1);
  };
  roots.sort((a, b) => a.span.start_ms - b.span.start_ms);
  for (const root of roots) visit(root, 0);

  const steps: TraceSemanticStep[] = ordered.map(({ span, depth }, index) =>
    toStep(span, depth, index),
  );

  const modelCallCount = steps.filter((step) => step.kind === 'model_call').length;
  const toolExecutionCount = steps.filter((step) => step.kind === 'tool_execution').length;
  const agentInvocationCount = steps.filter((step) => step.kind === 'agent_invocation').length;
  const errorCount = steps.filter((step) => step.is_error).length;
  const totalTokens = steps.reduce((sum, step) => sum + (step.total_tokens ?? 0), 0);
  const totalCost = steps.reduce((sum, step) => sum + (step.cost_usd ?? 0), 0);

  const promptTokenSeries: TraceSemanticPromptTokenPoint[] = steps
    .filter((step) => step.kind === 'model_call' && step.prompt_tokens !== null)
    .map((step, seriesIndex) => ({
      series_index: seriesIndex,
      span_id: step.span_id,
      title: step.title,
      prompt_tokens: step.prompt_tokens ?? 0,
    }));
  const maxPromptTokens = promptTokenSeries.reduce<number | null>(
    (max, point) => (max === null ? point.prompt_tokens : Math.max(max, point.prompt_tokens)),
    null,
  );

  return {
    trace_id: input.traceId ?? semantic[0]?.trace_id ?? null,
    fidelity: input.fidelity ?? 'full',
    steps,
    step_count: steps.length,
    model_call_count: modelCallCount,
    tool_execution_count: toolExecutionCount,
    agent_invocation_count: agentInvocationCount,
    error_step_count: errorCount,
    summed_tokens: totalTokens,
    summed_cost_usd: totalCost,
    max_prompt_tokens: maxPromptTokens,
    prompt_token_series: promptTokenSeries,
  };
}

function isSemanticSpan(span: OTelSpan): boolean {
  const genAi = span.gen_ai;
  const attrs = span.attributes ?? {};
  if (genAi?.span_type) return true;
  if (
    genAi?.operation_name ||
    genAi?.agent?.id ||
    genAi?.agent?.name ||
    genAi?.workflow?.name ||
    genAi?.tool?.name ||
    genAi?.tool?.call_id
  ) {
    return true;
  }
  return Boolean(
    str(attrs['gen_ai.operation.name']) ||
    str(attrs['gen_ai.agent.name']) ||
    str(attrs['gen_ai.tool.name']) ||
    str(attrs['gen_ai.tool.call.id']) ||
    hasInferencePayload(genAi, attrs) ||
    (typeof span.name === 'string' && span.name.startsWith('execute_tool ')),
  );
}

function toStep(span: OTelSpan, depth: number, index: number): TraceSemanticStep {
  const genAi = span.gen_ai;
  const attrs = span.attributes ?? {};
  const request = genAi?.request;
  const response = genAi?.response;
  const usage = genAi?.usage;
  const tool = genAi?.tool;
  const agent = genAi?.agent;
  const workflow = genAi?.workflow;

  const operationName = str(genAi?.operation_name) ?? str(attrs['gen_ai.operation.name']);
  const hasInferenceEvidence = hasInferencePayload(genAi, attrs);
  const spanType =
    genAISpanTypeFromOperation(operationName) ??
    explicitNonInferenceSpanType(genAi?.span_type) ??
    str(attrs['span.type']) ??
    (hasInferenceEvidence ? 'inference' : null);
  const toolName =
    str(tool?.name) ?? str(attrs['gen_ai.tool.name']) ?? toolNameFromSpanName(span.name);
  const toolCallId = str(tool?.call_id) ?? str(attrs['gen_ai.tool.call.id']);
  const toolCallArguments = firstJson([tool?.call_arguments, attrs['gen_ai.tool.call.arguments']]);
  const toolCallResult = firstJson([tool?.call_result, attrs['gen_ai.tool.call.result']]);
  const agentId = str(agent?.id) ?? str(attrs['gen_ai.agent.id']);
  const agentName =
    str(agent?.name) ?? str(attrs['gen_ai.agent.name']) ?? str(attrs['provon.subagent.name']);
  const workflowName = str(workflow?.name) ?? str(attrs['gen_ai.workflow.name']);
  const provider = str(genAi?.provider_name) ?? str(attrs['gen_ai.provider.name']);
  const modelId =
    str(response?.model) ??
    str(request?.model) ??
    str(attrs['gen_ai.response.model']) ??
    str(attrs['gen_ai.request.model']);

  const kind = classifyStep({
    spanType,
    toolName,
    agentId,
    agentName,
    workflowName,
  });

  const inputTokens =
    num(usage?.input_tokens) ??
    num(attrs['gen_ai.usage.input_tokens']) ??
    num(attrs['llm.usage.prompt_tokens']) ??
    num(attrs['usage.prompt_tokens']);
  const outputTokens =
    num(usage?.output_tokens) ??
    num(attrs['gen_ai.usage.output_tokens']) ??
    num(attrs['llm.usage.completion_tokens']) ??
    num(attrs['usage.completion_tokens']);
  const totalTokens =
    inputTokens === null && outputTokens === null ? null : (inputTokens ?? 0) + (outputTokens ?? 0);
  const costUsd = num(genAi?.cost?.total_cost_usd) ?? num(attrs['gen_ai.cost.total_cost_usd']);

  const context: TraceSemanticStepContext = {
    system_instructions: firstJson([
      genAi?.content?.system_instructions,
      attrs['gen_ai.system_instructions'],
    ]),
    input_messages: firstJson([
      genAi?.content?.input_messages,
      attrs['gen_ai.input.messages'],
      attrs['gen_ai.request.prompt'],
      attrs['gen_ai.prompt'],
      attrs['prompt'],
      attrs['input'],
    ]),
    output_messages: firstJson([
      genAi?.content?.output_messages,
      attrs['gen_ai.output.messages'],
      attrs['gen_ai.response.completion'],
      attrs['gen_ai.completion'],
      attrs['completion'],
      attrs['output'],
    ]),
    tool_definitions: firstJson([
      genAi?.content?.tool_definitions,
      attrs['gen_ai.tool.definitions'],
    ]),
  };

  const errorType = str(genAi?.error_type) ?? str(attrs['error.type']);
  const isError = String(span.status ?? '').toUpperCase() === 'ERROR' || Boolean(errorType);
  const startedAt = span.start_ms;
  const finishedAt = span.end_ms;

  return {
    span_id: span.span_id ?? '',
    parent_span_id: span.parent_span_id ?? null,
    semantic_depth: depth,
    display_index: index,
    kind,
    span_type: spanType,
    operation_name: operationName,
    title: stepTitle({ kind, toolName, agentName, workflowName, operationName, name: span.name }),
    subtitle: [modelId, provider].filter(Boolean).join(' · ') || null,
    status: span.status ?? 'UNSET',
    is_error: isError,
    error_type: errorType,
    finish_reasons:
      response?.finish_reasons ?? stringArray(attrs['gen_ai.response.finish_reasons']),
    started_at: startedAt,
    finished_at: finishedAt,
    latency_ms: Math.max(0, finishedAt - startedAt),
    model_id: modelId,
    provider,
    agent_id: agentId,
    agent_name: agentName,
    workflow_name: workflowName,
    tool_name: toolName,
    tool_call_id: toolCallId,
    tool_call_arguments: toolCallArguments,
    tool_call_result: toolCallResult,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: totalTokens,
    cost_usd: costUsd,
    prompt_tokens: kind === 'model_call' ? inputTokens : null,
    input_preview: previewFromMessages(context.input_messages),
    output_preview: previewFromMessages(context.output_messages),
    context,
    model_params: {
      model: str(request?.model) ?? modelId,
      temperature: num(request?.temperature) ?? num(attrs['gen_ai.request.temperature']),
      top_p: num(request?.top_p) ?? num(attrs['gen_ai.request.top_p']),
      top_k: num(request?.top_k) ?? num(attrs['gen_ai.request.top_k']),
      max_tokens: num(request?.max_tokens) ?? num(attrs['gen_ai.request.max_tokens']),
      frequency_penalty:
        num(request?.frequency_penalty) ?? num(attrs['gen_ai.request.frequency_penalty']),
      presence_penalty:
        num(request?.presence_penalty) ?? num(attrs['gen_ai.request.presence_penalty']),
      stop_sequences:
        request?.stop_sequences ?? stringArray(attrs['gen_ai.request.stop_sequences']),
      seed: num(request?.seed) ?? num(attrs['gen_ai.request.seed']),
    },
  };
}

function explicitNonInferenceSpanType(spanType: unknown): string | null {
  const value = str(spanType);
  return value === 'inference' ? null : value;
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
      return 'create_agent';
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

function hasInferencePayload(
  genAi: OTelSpan['gen_ai'] | null | undefined,
  attrs: Record<string, unknown>,
): boolean {
  return Boolean(
    str(genAi?.request?.model) ||
    str(genAi?.response?.model) ||
    genAi?.content?.input_messages != null ||
    genAi?.content?.output_messages != null ||
    num(genAi?.usage?.input_tokens) !== null ||
    num(genAi?.usage?.output_tokens) !== null ||
    str(attrs['gen_ai.request.model']) ||
    str(attrs['gen_ai.response.model']) ||
    attrs['gen_ai.input.messages'] !== undefined ||
    attrs['gen_ai.output.messages'] !== undefined ||
    attrs['gen_ai.request.prompt'] !== undefined ||
    attrs['gen_ai.prompt'] !== undefined ||
    attrs['gen_ai.response.completion'] !== undefined ||
    attrs['gen_ai.completion'] !== undefined ||
    attrs['gen_ai.usage.input_tokens'] !== undefined ||
    attrs['gen_ai.usage.output_tokens'] !== undefined,
  );
}

function classifyStep(input: {
  spanType: string | null;
  toolName: string | null;
  agentId: string | null;
  agentName: string | null;
  workflowName: string | null;
}): TraceSemanticStepKind {
  switch (input.spanType) {
    case 'inference':
      return 'model_call';
    case 'execute_tool':
      return 'tool_execution';
    case 'invoke_agent':
    case 'create_agent':
      return 'agent_invocation';
    case 'invoke_workflow':
      return 'workflow_invocation';
    case 'retrieval':
      return 'retrieval';
    case 'embeddings':
      return 'embeddings';
    default:
      break;
  }
  if (input.toolName) return 'tool_execution';
  if (input.workflowName) return 'workflow_invocation';
  if (input.agentId || input.agentName) return 'agent_invocation';
  return 'other';
}

function stepTitle(input: {
  kind: TraceSemanticStepKind;
  toolName: string | null;
  agentName: string | null;
  workflowName: string | null;
  operationName: string | null;
  name: string | null | undefined;
}): string {
  if (input.toolName) return input.toolName;
  if (input.agentName) return input.agentName;
  if (input.workflowName) return input.workflowName;
  if (input.kind === 'model_call') return input.operationName ?? input.name ?? 'Model call';
  return input.operationName ?? input.name ?? 'Step';
}

function toolNameFromSpanName(name: string | null | undefined): string | null {
  if (!name || !name.startsWith('execute_tool ')) return null;
  return name.slice('execute_tool '.length).trim() || null;
}

function previewFromMessages(value: JsonValue | null): string | null {
  if (value === null) return null;
  const text = messagesText(value).trim();
  return text.length > 0 ? (text.length > 280 ? `${text.slice(0, 280)}…` : text) : null;
}

function messagesText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(messagesText).filter(Boolean).join('\n');
  const obj = value as Record<string, JsonValue>;
  if (typeof obj['content'] === 'string') return obj['content'];
  if (Array.isArray(obj['content'])) return messagesText(obj['content']);
  if (Array.isArray(obj['parts'])) return messagesText(obj['parts']);
  if (typeof obj['text'] === 'string') return obj['text'];
  return '';
}

function firstJson(values: readonly unknown[]): JsonValue | null {
  for (const value of values) {
    const json = coerceJson(value);
    if (json !== null) return json;
  }
  return null;
}

function coerceJson(value: unknown): JsonValue | null {
  if (value === undefined || value === null) return null;
  return toJsonValue(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const strings = value.filter((entry): entry is string => typeof entry === 'string');
  return strings.length > 0 ? strings : null;
}
