import {
  genAISemanticsFromAttributes,
  userSemanticsFromAttributes,
  type AttributeValue,
  type OTelSpan,
  type SpanKind,
  type SpanStatusCode,
} from '@provon/telemetry-schema';
import { agentDisplayLabel } from '@provon/agent-catalog';
import { deriveTranscriptSpanId } from './ids.js';
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptSource,
  AgentTranscriptTokenUsage,
} from './transcript.js';

export interface AgentTranscriptOtelProjectionOptions {
  resourceAttributes?: Record<string, AttributeValue>;
}

const SCOPE_NAME = 'provon.agent-transcripts';
const COMPLETION_CONTRACT_ATTRIBUTE = 'provon.conversation.completion_contract';

/**
 * Known interactive agent transcript protocols close a run either with a final
 * user-facing message or a structured terminal/error boundary. The adapter—not
 * the diagnostics layer—declares that contract; generic transcripts remain
 * unknown and must abstain on terminal-absence diagnosis.
 */
const SOURCE_COMPLETION_CONTRACTS: Partial<Record<AgentTranscriptSource, 'either'>> = {
  'claude-code': 'either',
  codex: 'either',
  pi: 'either',
};

export function projectAgentTranscriptToSpans(
  transcript: AgentTranscript,
  options: AgentTranscriptOtelProjectionOptions = {},
): OTelSpan[] {
  const source = sourceMetadata(transcript.source);
  const rootSpanId = rootSpanIdForTranscript(transcript);
  const eventSpanIds = new Map<string, string>();
  const toolCallSpanIds = new Map<string, string>();
  const resourceAttributes = definedAttributes({
    ...(options.resourceAttributes ?? {}),
    'service.name': source.serviceName,
    'service.version': firstNonNull(transcript.events.map((event) => event.version)),
  });

  for (const event of transcript.events) {
    const spanId = spanIdForEvent(transcript, event);
    eventSpanIds.set(event.id, spanId);
    if (event.kind === 'tool_call' && event.toolCallId) {
      toolCallSpanIds.set(event.toolCallId, spanId);
    }
  }

  return [
    rootSpan(transcript, rootSpanId, resourceAttributes),
    ...transcript.events.map((event, index) =>
      eventSpan({
        transcript,
        event,
        index,
        rootSpanId,
        eventSpanIds,
        toolCallSpanIds,
        resourceAttributes,
      }),
    ),
  ];
}

function rootSpan(
  transcript: AgentTranscript,
  rootSpanId: string,
  resourceAttributes: Record<string, AttributeValue>,
): OTelSpan {
  const source = sourceMetadata(transcript.source);
  const usage = aggregateUsage(transcript.events.map((event) => event.usage));
  const attributes = definedAttributes({
    ...transcript.attributes,
    ...(SOURCE_COMPLETION_CONTRACTS[transcript.source]
      ? { [COMPLETION_CONTRACT_ATTRIBUTE]: SOURCE_COMPLETION_CONTRACTS[transcript.source] }
      : {}),
    'gen_ai.operation.name': 'invoke_agent',
    'gen_ai.agent.name': source.agentName,
    'gen_ai.conversation.id': transcript.conversationId,
    ...usageAttributes(usage),
  });
  const startMs = transcript.startedAtMs;

  return projectedSpan({
    transcript,
    spanId: rootSpanId,
    parentSpanId: null,
    name: `${source.agentName} session`,
    kind: 'INTERNAL',
    startMs,
    endMs: Math.max(startMs + 1, transcript.endedAtMs + 1),
    status: transcript.events.some((event) => event.status === 'error') ? 'ERROR' : 'OK',
    attributes,
    resourceAttributes,
  });
}

function eventSpan(input: {
  transcript: AgentTranscript;
  event: AgentTranscriptEvent;
  index: number;
  rootSpanId: string;
  eventSpanIds: ReadonlyMap<string, string>;
  toolCallSpanIds: ReadonlyMap<string, string>;
  resourceAttributes: Record<string, AttributeValue>;
}): OTelSpan {
  const startMs = input.event.timestampMs ?? input.transcript.startedAtMs + input.index;
  return projectedSpan({
    transcript: input.transcript,
    spanId: spanIdForEvent(input.transcript, input.event),
    parentSpanId: parentSpanIdForEvent(input),
    name: spanName(input.event),
    kind:
      input.event.kind === 'tool_call' || input.event.kind === 'tool_result'
        ? 'CLIENT'
        : 'INTERNAL',
    startMs,
    endMs: startMs + 1,
    status: input.event.status === 'error' ? 'ERROR' : input.event.status === 'ok' ? 'OK' : 'UNSET',
    attributes: eventAttributes(input.transcript, input.event),
    resourceAttributes: input.resourceAttributes,
  });
}

function projectedSpan(input: {
  transcript: AgentTranscript;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  status: SpanStatusCode;
  attributes: Record<string, AttributeValue>;
  resourceAttributes: Record<string, AttributeValue>;
}): OTelSpan {
  const user = userSemanticsFromAttributes(input.attributes, { trustedJsonValues: true });
  const genAI = genAISemanticsFromAttributes(input.attributes, { trustedJsonValues: true });

  return {
    user_id: user?.id ?? null,
    conversation_id: input.transcript.conversationId,
    trace_id: input.transcript.traceId,
    span_id: input.spanId,
    parent_span_id: input.parentSpanId,
    name: input.name,
    kind: input.kind,
    start_ms: input.startMs,
    end_ms: input.endMs,
    status: input.status,
    attributes: input.attributes,
    resource_attributes: input.resourceAttributes,
    scope_name: SCOPE_NAME,
    events: [],
    user,
    gen_ai: genAI,
  };
}

function parentSpanIdForEvent(input: {
  event: AgentTranscriptEvent;
  rootSpanId: string;
  eventSpanIds: ReadonlyMap<string, string>;
  toolCallSpanIds: ReadonlyMap<string, string>;
}): string {
  if (input.event.kind === 'tool_result' && input.event.toolCallId) {
    const toolCallSpanId = input.toolCallSpanIds.get(input.event.toolCallId);
    if (toolCallSpanId) return toolCallSpanId;
  }
  if (input.event.parentId) {
    const parentSpanId = input.eventSpanIds.get(input.event.parentId);
    if (parentSpanId) return parentSpanId;
  }
  return input.rootSpanId;
}

function eventAttributes(
  transcript: AgentTranscript,
  event: AgentTranscriptEvent,
): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue | undefined> = {
    ...event.attributes,
    'gen_ai.conversation.id': transcript.conversationId,
    // Shared identity with the guard delta entry id and the source record:
    // `provon.record.id` is the JSONL line, `provon.record.item_id` is the
    // exact projected item id (== guard delta `id`).
    'provon.record.id': event.recordKey ?? event.id,
    'provon.record.item_id': event.id,
  };

  assignUsageAttributes(attributes, event.usage);
  if (event.model) {
    attributes[event.role === 'assistant' ? 'gen_ai.response.model' : 'gen_ai.request.model'] =
      event.model;
  }

  if (event.kind === 'message' || event.kind === 'reasoning') {
    attributes['gen_ai.operation.name'] = 'chat';
    if (event.kind === 'reasoning' || event.role === 'assistant') {
      attributes['gen_ai.output.messages'] = [{ role: 'assistant', content: event.text ?? '' }];
    } else if (event.role === 'user') {
      attributes['gen_ai.input.messages'] = [{ role: 'user', content: event.text ?? '' }];
    } else if (event.text) {
      attributes['gen_ai.input.messages'] = [{ role: event.role ?? 'system', content: event.text }];
    }
    return definedAttributes(attributes);
  }

  if (event.kind === 'tool_call' || event.kind === 'tool_result') {
    attributes['gen_ai.operation.name'] = 'execute_tool';
    attributes['gen_ai.tool.name'] = event.toolName ?? undefined;
    attributes['gen_ai.tool.call.id'] = event.toolCallId ?? undefined;
    attributes['gen_ai.tool.call.arguments'] = event.toolArguments ?? undefined;
    attributes['gen_ai.tool.call.result'] = event.toolResult ?? undefined;
    if (event.status === 'error') attributes['error.type'] = 'tool_error';
    return definedAttributes(attributes);
  }

  if (event.kind === 'lifecycle') {
    attributes['gen_ai.operation.name'] = 'session_lifecycle';
    // The full record is already in `provon.transcript.record`; mirror the
    // human-readable summary under a lifecycle-specific key, never as model
    // output messages (these records are agent/runtime state, not assistant text).
    if (event.text) attributes['provon.lifecycle.text'] = event.text;
    return definedAttributes(attributes);
  }

  attributes['gen_ai.operation.name'] = 'chat';
  if (event.text) {
    attributes['gen_ai.output.messages'] = [{ role: event.role ?? 'system', content: event.text }];
  }
  return definedAttributes(attributes);
}

function assignUsageAttributes(
  attributes: Record<string, AttributeValue | undefined>,
  usage: AgentTranscriptTokenUsage,
): void {
  if (usage.inputTokens !== undefined) {
    attributes['gen_ai.usage.input_tokens'] = usage.inputTokens;
  }
  if (usage.outputTokens !== undefined) {
    attributes['gen_ai.usage.output_tokens'] = usage.outputTokens;
  }
  if (usage.reasoningOutputTokens !== undefined) {
    attributes['gen_ai.usage.reasoning.output_tokens'] = usage.reasoningOutputTokens;
  }
  if (usage.cacheCreationInputTokens !== undefined) {
    attributes['gen_ai.usage.cache_creation.input_tokens'] = usage.cacheCreationInputTokens;
  }
  if (usage.cacheReadInputTokens !== undefined) {
    attributes['gen_ai.usage.cache_read.input_tokens'] = usage.cacheReadInputTokens;
  }
}

function spanName(event: AgentTranscriptEvent): string {
  if (event.kind === 'reasoning') return 'reasoning';
  if (event.kind === 'message') return `${event.role ?? 'unknown'} message`;
  if (event.kind === 'tool_call') return event.toolName ? `call ${event.toolName}` : 'tool call';
  if (event.kind === 'tool_result') {
    return event.toolCallId ? `result ${event.toolCallId}` : 'tool result';
  }
  if (event.kind === 'lifecycle') return lifecycleSpanName(event.lifecycleType);
  return 'session event';
}

function lifecycleSpanName(type: AgentTranscriptEvent['lifecycleType']): string {
  switch (type) {
    case 'context_compaction':
      return 'context compaction';
    case 'compaction_boundary':
      return 'compaction boundary';
    case 'message_splice':
      return 'message splice';
    case 'permission_mode':
      return 'permission mode change';
    default:
      return 'lifecycle event';
  }
}

function rootSpanIdForTranscript(transcript: AgentTranscript): string {
  return deriveTranscriptSpanId(['root', transcript.source, transcript.sessionId]);
}

function spanIdForEvent(transcript: AgentTranscript, event: AgentTranscriptEvent): string {
  return deriveTranscriptSpanId([
    'event',
    transcript.source,
    transcript.sessionId,
    event.id,
    event.kind,
  ]);
}

function aggregateUsage(usages: readonly AgentTranscriptTokenUsage[]): AgentTranscriptTokenUsage {
  const out: AgentTranscriptTokenUsage = {};
  for (const usage of usages) {
    addUsage(out, 'inputTokens', usage.inputTokens);
    addUsage(out, 'outputTokens', usage.outputTokens);
    addUsage(out, 'reasoningOutputTokens', usage.reasoningOutputTokens);
    addUsage(out, 'cacheCreationInputTokens', usage.cacheCreationInputTokens);
    addUsage(out, 'cacheReadInputTokens', usage.cacheReadInputTokens);
  }
  return out;
}

function addUsage(
  target: AgentTranscriptTokenUsage,
  key: keyof AgentTranscriptTokenUsage,
  value: number | undefined,
): void {
  if (value !== undefined) target[key] = (target[key] ?? 0) + value;
}

function usageAttributes(usage: AgentTranscriptTokenUsage): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue | undefined> = {};
  assignUsageAttributes(attributes, usage);
  return definedAttributes(attributes);
}

function definedAttributes(
  attributes: Readonly<Record<string, AttributeValue | undefined>>,
): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function firstNonNull(values: ReadonlyArray<string | null>): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.length > 0);
}

const SERVICE_NAMES: Partial<Record<AgentTranscriptSource, string>> = {
  codebuddy: 'codebuddy',
  codex: 'codex',
  copilot: 'copilot',
  cursor: 'cursor',
  droid: 'droid',
  pi: 'pi-agent',
  qwen: 'qwen',
  antigravity: 'antigravity',
  hermes: 'hermes',
  kimi: 'kimi-code',
  minimax: 'minimax',
  trae: 'trae',
  workbuddy: 'workbuddy',
};

function sourceMetadata(source: AgentTranscriptSource): {
  serviceName: string;
  agentName: string;
} {
  if (source === 'generic') {
    return { serviceName: 'generic-agent', agentName: 'Agent' };
  }
  // One display name per agent, derived from the shared catalog.
  return {
    serviceName: SERVICE_NAMES[source] ?? 'claude-code',
    agentName: agentDisplayLabel(source) ?? 'Claude Code',
  };
}
