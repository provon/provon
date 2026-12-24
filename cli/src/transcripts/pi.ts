import type { JsonValue } from '@provon/telemetry-schema/json';
import {
  assignString,
  assignUserAttributes,
  booleanField,
  buildTranscriptEvent,
  firstIntegerField,
  mergeAttributes,
  normalizeTranscriptEvents,
  objectField,
  roleFromValue,
  stringField,
  timestampMsFromValue,
  type TranscriptEventContext,
} from './transcript-event.js';
import { deriveTranscriptTraceId, transcriptConversationId } from './ids.js';
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptSource,
  AgentTranscriptTokenUsage,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParsePiTranscriptInput {
  text: string;
  filePath?: string;
  source?: AgentTranscriptSource;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

type ParseContext = TranscriptEventContext;

interface ParsedRecord {
  record: Record<string, unknown>;
  lineNumber: number;
}

export function parsePiTranscript(input: ParsePiTranscriptInput): AgentTranscript {
  const source = input.source ?? 'pi';
  const warnings: string[] = [];
  const ctx: ParseContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const records = parsePiRecords(input.text, warnings);
  const sourceFiles = input.filePath ? [input.filePath] : [];
  const events: AgentTranscriptEvent[] = [];
  let sessionId: string | null = null;
  let projectPath: string | null = null;
  let cwd: string | null = null;
  let version: string | null = null;
  let currentModel: string | null = null;
  let currentProvider: string | null = null;
  const sessionAttributes: Record<string, JsonValue> = {};

  for (const parsed of records) {
    const type = stringField(parsed.record, 'type') ?? stringField(parsed.record, 'kind');
    sessionId ??=
      stringField(parsed.record, 'sessionId') ??
      stringField(parsed.record, 'session_id') ??
      stringField(parsed.record, 'conversationId') ??
      stringField(parsed.record, 'conversation_id') ??
      (type === 'session' ? stringField(parsed.record, 'id') : null);
    cwd ??= stringField(parsed.record, 'cwd') ?? stringField(parsed.record, 'workingDirectory');
    projectPath ??=
      stringField(parsed.record, 'projectPath') ??
      stringField(parsed.record, 'project_path') ??
      cwd;
    version ??= stringField(parsed.record, 'version') ?? stringField(parsed.record, 'agentVersion');

    if (type === 'session') {
      mergeAttributes(sessionAttributes, piSessionAttributes(parsed.record));
      continue;
    }
    if (type === 'model_change') {
      currentProvider = stringField(parsed.record, 'provider') ?? currentProvider;
      currentModel = stringField(parsed.record, 'modelId') ?? currentModel;
      assignString(sessionAttributes, 'gen_ai.provider.name', currentProvider);
      assignString(sessionAttributes, 'gen_ai.request.model', currentModel);
      continue;
    }
    if (type === 'thinking_level_change') {
      continue;
    }

    events.push(
      ...eventsFromPiRecord({
        record: parsed.record,
        lineNumber: parsed.lineNumber,
        cwd,
        version,
        currentModel,
        currentProvider,
        ctx,
      }),
    );
  }

  const pairedEvents = dropUnmatchedToolResults(events, warnings);
  const resolvedSessionId =
    sessionId ?? input.fallbackSessionId ?? inferSessionIdFromPath(input.filePath) ?? 'unknown';
  const normalized = normalizeTranscriptEvents(pairedEvents, {
    cwd,
    version,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  const conversationId = transcriptConversationId(source, resolvedSessionId);

  return {
    source,
    sessionId: resolvedSessionId,
    conversationId,
    traceId: deriveTranscriptTraceId(source, resolvedSessionId),
    projectPath,
    cwd,
    startedAtMs: normalized.startedAtMs,
    endedAtMs: normalized.endedAtMs,
    sourceFiles,
    attributes: sessionAttributes,
    events: normalized.events,
    warnings,
  };
}

function eventsFromPiRecord(input: {
  record: Record<string, unknown>;
  lineNumber: number;
  cwd: string | null;
  version: string | null;
  currentModel: string | null;
  currentProvider: string | null;
  ctx: ParseContext;
}): AgentTranscriptEvent[] {
  const message = objectField(input.record, 'message');
  const timestampMs = timestampMsFromValue(
    input.record.timestamp ??
      input.record.createdAt ??
      input.record.time ??
      message?.timestamp ??
      message?.createdAt,
  );
  const id =
    stringField(input.record, 'id') ??
    stringField(input.record, 'uuid') ??
    stringField(input.record, 'eventId') ??
    `line-${input.lineNumber}`;
  const parentId =
    stringField(input.record, 'parentId') ??
    stringField(input.record, 'parent_id') ??
    stringField(input.record, 'parentUuid');
  const type = stringField(input.record, 'type') ?? stringField(input.record, 'kind');
  const role = roleFromValue(
    stringField(input.record, 'role') ?? stringField(message, 'role') ?? roleFromType(type),
  );
  const model =
    stringField(input.record, 'model') ??
    stringField(input.record, 'modelName') ??
    stringField(input.record, 'modelId') ??
    stringField(message, 'model') ??
    input.currentModel;
  const requestId =
    stringField(input.record, 'requestId') ?? stringField(input.record, 'request_id');
  const attributes = piAttributes(input.record);
  if (message) assignUserAttributes(attributes, message);
  assignString(
    attributes,
    'gen_ai.provider.name',
    stringField(message, 'provider') ?? input.currentProvider,
  );
  assignString(attributes, 'gen_ai.response.id', stringField(message, 'responseId'));
  const stopReason = stringField(message, 'stopReason');
  if (stopReason) attributes['gen_ai.response.finish_reasons'] = [stopReason];
  const out: AgentTranscriptEvent[] = [];
  const recordUsage = usageFromRecord(message ?? input.record);

  const text =
    textFromUnknown(message?.content) ??
    textFromUnknown(message) ??
    textFromUnknown(input.record.content) ??
    textFromUnknown(input.record.message) ??
    stringField(input.record, 'text') ??
    stringField(input.record, 'body');
  const reasoningParts = [
    ...reasoningPartsFromContent(input.record.content),
    ...(message ? reasoningPartsFromContent(message.content) : []),
  ];
  for (const [index, reasoning] of reasoningParts.entries()) {
    out.push(
      buildTranscriptEvent({
        id: `${id}:reasoning:${index}`,
        parentId,
        kind: 'reasoning',
        role: 'assistant',
        timestampMs,
        text: reasoning,
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: text ? {} : recordUsage,
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    );
  }

  if (role && role !== 'tool' && text && !isToolRecord(type, input.record)) {
    out.push(
      buildTranscriptEvent({
        id,
        parentId,
        kind: 'message',
        role,
        timestampMs,
        text,
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: recordUsage,
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    );
  }

  const toolCalls = [
    ...toolCallsFromRecord(input.record),
    ...(message ? toolCallsFromRecord(message) : []),
  ];
  for (const [index, tool] of toolCalls.entries()) {
    out.push(
      buildTranscriptEvent({
        id: `${id}:tool-call:${index}`,
        parentId: id,
        kind: 'tool_call',
        role: 'assistant',
        timestampMs,
        text: null,
        toolName: tool.name,
        toolCallId: tool.callId,
        toolArguments: sanitizeTranscriptValue(tool.arguments, input.ctx.sanitization),
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: {},
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    );
  }

  const toolResult =
    toolResultFromRecord(input.record) ?? (message ? toolResultFromRecord(message) : null);
  if (toolResult) {
    out.push(
      buildTranscriptEvent({
        id: `${id}:tool-result`,
        parentId,
        kind: 'tool_result',
        role: 'tool',
        timestampMs,
        text: typeof toolResult.result === 'string' ? toolResult.result : null,
        toolName: toolResult.name,
        toolCallId: toolResult.callId,
        toolResult: sanitizeTranscriptValue(toolResult.result, input.ctx.sanitization),
        status: toolResult.isError ? 'error' : 'ok',
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: {},
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    );
  }

  return out;
}

function parsePiRecords(text: string, warnings: string[]): ParsedRecord[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return recordsFromJson(JSON.parse(trimmed) as unknown);
    } catch {
      // Fall through to JSONL. Some logs start with JSON objects per line.
    }
  }

  const out: ParsedRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || line.trim().length === 0) continue;
    try {
      const value = JSON.parse(line) as unknown;
      for (const record of recordsFromJson(value)) {
        out.push({ record: record.record, lineNumber: index + 1 });
      }
    } catch (error) {
      warnings.push(`Line ${index + 1}: invalid JSON (${errorMessage(error)}).`);
    }
  }
  return out;
}

function recordsFromJson(value: unknown): ParsedRecord[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      recordsFromJson(item).map((record) => ({ ...record, lineNumber: index + 1 })),
    );
  }
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  for (const key of ['events', 'messages', 'turns', 'records']) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      const parent = parentMetadata(record);
      return nested.flatMap((item, index) =>
        recordsFromJson(mergeParentMetadata(parent, item)).map((child) => ({
          ...child,
          lineNumber: index + 1,
        })),
      );
    }
  }
  return [{ record, lineNumber: 1 }];
}

function parentMetadata(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'events' || key === 'messages' || key === 'turns' || key === 'records') continue;
    out[key] = value;
  }
  return out;
}

function mergeParentMetadata(parent: Record<string, unknown>, child: unknown): unknown {
  if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
  return { ...parent, ...(child as Record<string, unknown>) };
}

function toolCallsFromRecord(record: Record<string, unknown>): Array<{
  name: string | null;
  callId: string | null;
  arguments: unknown;
}> {
  const calls =
    arrayField(record, 'tool_calls') ??
    arrayField(record, 'toolCalls') ??
    arrayField(record, 'tools') ??
    null;
  const out: Array<{ name: string | null; callId: string | null; arguments: unknown }> = [];
  for (const call of calls ?? []) {
    if (!call || typeof call !== 'object' || Array.isArray(call)) continue;
    out.push(toolCallFromObject(call as Record<string, unknown>));
  }
  for (const part of arrayField(record, 'content') ?? []) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const contentPart = part as Record<string, unknown>;
    if (stringField(contentPart, 'type') !== 'toolCall') continue;
    out.push(toolCallFromObject(contentPart));
  }

  const type = stringField(record, 'type') ?? stringField(record, 'kind');
  if (type === 'tool_call' || type === 'toolCall' || type === 'function_call') {
    out.push(toolCallFromObject(record));
  }
  const direct = objectField(record, 'tool_call') ?? objectField(record, 'toolCall');
  if (direct) out.push(toolCallFromObject(direct));
  return out;
}

function toolCallFromObject(record: Record<string, unknown>): {
  name: string | null;
  callId: string | null;
  arguments: unknown;
} {
  const fn = objectField(record, 'function');
  return {
    name:
      stringField(record, 'name') ??
      stringField(record, 'toolName') ??
      stringField(record, 'tool_name') ??
      stringField(fn, 'name'),
    callId:
      stringField(record, 'id') ??
      stringField(record, 'call_id') ??
      stringField(record, 'callId') ??
      stringField(record, 'tool_call_id'),
    arguments:
      parseJsonString(record.arguments) ??
      parseJsonString(record.args) ??
      parseJsonString(record.input) ??
      parseJsonString(fn?.arguments) ??
      null,
  };
}

function toolResultFromRecord(record: Record<string, unknown>): {
  name: string | null;
  callId: string | null;
  result: unknown;
  isError: boolean;
} | null {
  const type = stringField(record, 'type') ?? stringField(record, 'kind');
  const role = stringField(record, 'role');
  const direct = objectField(record, 'tool_result') ?? objectField(record, 'toolResult');
  const source =
    direct ??
    (type === 'tool_result' ||
    type === 'function_call_output' ||
    role === 'toolResult' ||
    role === 'tool'
      ? record
      : null);
  if (!source) return null;
  const isError =
    booleanField(source, 'is_error') ??
    booleanField(source, 'isError') ??
    stringField(source, 'status') === 'error';
  const result = toolResultValue(source);
  return {
    name: stringField(source, 'name') ?? stringField(source, 'toolName'),
    callId:
      stringField(source, 'call_id') ??
      stringField(source, 'callId') ??
      stringField(source, 'toolCallId') ??
      stringField(source, 'tool_call_id') ??
      stringField(source, 'id'),
    result:
      isError && typeof result === 'string' && !/^error/i.test(result)
        ? `Error: ${result}`
        : result,
    isError,
  };
}

function piAttributes(record: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignUserAttributes(out, record);
  return out;
}

function piSessionAttributes(record: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignUserAttributes(out, record);
  return out;
}

function textFromUnknown(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const text = stringField(record, 'text') ?? stringField(record, 'content');
    if (text) parts.push(text);
    else if (stringField(record, 'type') === 'image') parts.push('[image]');
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function dropUnmatchedToolResults(
  events: readonly AgentTranscriptEvent[],
  warnings: string[],
): AgentTranscriptEvent[] {
  const seenCalls = new Set<string>();
  const completedCalls = new Set<string>();
  const out: AgentTranscriptEvent[] = [];

  for (const event of events) {
    if (event.kind === 'tool_call' && event.toolCallId) {
      seenCalls.add(event.toolCallId);
      out.push(event);
      continue;
    }
    if (event.kind === 'tool_result' && event.toolCallId) {
      if (!seenCalls.has(event.toolCallId)) {
        warnings.push(`Dropped orphan Pi tool result for ${JSON.stringify(event.toolCallId)}.`);
        continue;
      }
      if (completedCalls.has(event.toolCallId)) {
        warnings.push(`Dropped duplicate Pi tool result for ${JSON.stringify(event.toolCallId)}.`);
        continue;
      }
      completedCalls.add(event.toolCallId);
      out.push(event);
      continue;
    }
    out.push(event);
  }

  return out;
}

function reasoningPartsFromContent(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (stringField(record, 'type') !== 'thinking') continue;
    const text = stringField(record, 'thinking') ?? stringField(record, 'text');
    if (text) out.push(text);
  }
  return out;
}

function toolResultValue(source: Record<string, unknown>): unknown {
  return (
    source.output ??
    source.result ??
    textFromUnknown(source.content) ??
    source.content ??
    source.message ??
    null
  );
}

function usageFromRecord(record: Record<string, unknown>): AgentTranscriptTokenUsage {
  const usage = objectField(record, 'usage') ?? {};
  return {
    ...(firstIntegerField(usage, ['input_tokens', 'input']) !== null
      ? { inputTokens: firstIntegerField(usage, ['input_tokens', 'input'])! }
      : {}),
    ...(firstIntegerField(usage, ['output_tokens', 'output']) !== null
      ? { outputTokens: firstIntegerField(usage, ['output_tokens', 'output'])! }
      : {}),
    ...(firstIntegerField(usage, ['cache_read_input_tokens', 'cacheRead']) !== null
      ? {
          cacheReadInputTokens: firstIntegerField(usage, ['cache_read_input_tokens', 'cacheRead'])!,
        }
      : {}),
    ...(firstIntegerField(usage, ['cache_creation_input_tokens', 'cacheWrite']) !== null
      ? {
          cacheCreationInputTokens: firstIntegerField(usage, [
            'cache_creation_input_tokens',
            'cacheWrite',
          ])!,
        }
      : {}),
    ...(firstIntegerField(usage, ['reasoning_output_tokens', 'reasoning']) !== null
      ? {
          reasoningOutputTokens: firstIntegerField(usage, [
            'reasoning_output_tokens',
            'reasoning',
          ])!,
        }
      : {}),
  };
}

function isToolRecord(type: string | null, record: Record<string, unknown>): boolean {
  return (
    type === 'tool_call' ||
    type === 'function_call' ||
    type === 'tool_result' ||
    type === 'function_call_output' ||
    Boolean(record.tool_call || record.toolCall || record.tool_result || record.toolResult)
  );
}

function roleFromType(type: string | null): string | null {
  if (type === 'user' || type === 'assistant' || type === 'system' || type === 'tool') return type;
  return null;
}

function parseJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function inferSessionIdFromPath(path: string | undefined): string | null {
  if (!path) return null;
  const basename = path.split(/[\\/]/).at(-1);
  if (!basename) return null;
  const withoutExtension = basename.replace(/\.(jsonl|json)$/i, '');
  return withoutExtension.length > 0 ? withoutExtension : null;
}

function arrayField(record: Record<string, unknown>, key: string): unknown[] | null {
  const value = record[key];
  return Array.isArray(value) ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
