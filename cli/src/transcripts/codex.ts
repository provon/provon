import type { JsonValue } from '@provon/telemetry-schema/json';
import {
  assignString,
  assignUserAttributes,
  buildTranscriptEvent,
  integerField,
  mergeAttributes,
  normalizeTranscriptEvents,
  objectFieldOrEmpty as objectField,
  roleFromValue,
  stringField,
  timestampMsFromValue,
  type TranscriptEventContext,
} from './transcript-event.js';
import { deriveTranscriptTraceId, transcriptConversationId } from './ids.js';
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptRole,
  AgentTranscriptTokenUsage,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseCodexJsonlInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  sanitization?: TranscriptSanitizationOptions;
}

interface ParseContext extends TranscriptEventContext {
  warnings: string[];
}

type CodexMessageSource = 'visible' | 'model-history' | null;

interface CodexEventCandidate {
  event: AgentTranscriptEvent;
  messageSource: CodexMessageSource;
}

const INJECTED_USER_PREFIXES = [
  '<environment_context>',
  '<user_instructions>',
  '<permissions instructions>',
  '<turn_context>',
];

export function parseCodexJsonlTranscript(input: ParseCodexJsonlInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: ParseContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
    warnings,
  };
  const eventCandidates: CodexEventCandidate[] = [];
  const sourceFiles = input.filePath ? [input.filePath] : [];
  let sessionId: string | null = null;
  let projectPath: string | null = null;
  let cwd: string | null = null;
  let version: string | null = null;
  const sessionAttributes: Record<string, JsonValue> = {};

  const lines = input.text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line || line.trim().length === 0) continue;

    const record = parseJsonLine(line, lineNumber, warnings);
    if (!record) continue;

    const type = stringField(record, 'type');
    const payload = objectField(record, 'payload');
    if (type === 'session_meta') {
      sessionId ??= stringField(payload, 'id') ?? stringField(record, 'id');
      cwd ??= stringField(payload, 'cwd') ?? stringField(record, 'cwd');
      projectPath ??= cwd;
      version ??= stringField(payload, 'cli_version') ?? stringField(record, 'cli_version');
      mergeAttributes(sessionAttributes, codexSessionMetaAttributes(payload, input.sanitization));
      continue;
    }
    if (type === 'turn_context') {
      cwd ??= stringField(payload, 'cwd') ?? stringField(record, 'cwd');
      projectPath ??= cwd;
      mergeAttributes(sessionAttributes, codexTurnContextAttributes(payload));
      continue;
    }
    if (stringField(payload, 'type') === 'token_count') {
      mergeAttributes(sessionAttributes, codexTokenCountAttributes(payload));
      continue;
    }

    const recordEvents = eventsFromCodexRecord({
      record,
      recordType: type,
      payload,
      lineNumber,
      cwd,
      version,
      ctx,
    });
    const messageSource = codexMessageSource(type, payload);
    eventCandidates.push(
      ...recordEvents.map((event) => ({
        event,
        messageSource: event.kind === 'message' ? messageSource : null,
      })),
    );
  }

  // Codex intentionally persists model-history ResponseItems alongside user-visible events.
  // Match Codex's own transcript projection: visible events win per role, while ResponseItems
  // remain a fallback for rollout variants that do not contain the corresponding visible events.
  const visibleMessageRoles = new Set(
    eventCandidates
      .filter(({ messageSource }) => messageSource === 'visible')
      .map(({ event }) => event.role)
      .filter((role): role is AgentTranscriptRole => role !== null),
  );
  const events = eventCandidates
    .filter(
      ({ event, messageSource }) =>
        messageSource !== 'model-history' ||
        event.role === null ||
        !visibleMessageRoles.has(event.role),
    )
    .map(({ event }) => event);
  const resolvedSessionId = sessionId ?? inferSessionIdFromPath(input.filePath) ?? 'unknown';
  const normalized = normalizeTranscriptEvents(events, {
    cwd,
    version,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  const conversationId = transcriptConversationId('codex', resolvedSessionId);

  return {
    source: 'codex',
    sessionId: resolvedSessionId,
    conversationId,
    traceId: deriveTranscriptTraceId('codex', resolvedSessionId),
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

function eventsFromCodexRecord(input: {
  record: Record<string, unknown>;
  recordType: string | null;
  payload: Record<string, unknown>;
  lineNumber: number;
  cwd: string | null;
  version: string | null;
  ctx: ParseContext;
}): AgentTranscriptEvent[] {
  const item = Object.keys(input.payload).length > 0 ? input.payload : input.record;
  const itemType = stringField(item, 'type') ?? stringField(input.payload, 'type');
  const timestampMs = timestampMsFromValue(input.record.timestamp ?? input.payload.timestamp);
  const id =
    stringField(item, 'id') ?? stringField(input.record, 'id') ?? `line-${input.lineNumber}`;
  const model = stringField(item, 'model') ?? stringField(input.payload, 'model');
  const requestId =
    stringField(input.record, 'request_id') ?? stringField(input.payload, 'request_id');
  const attributes = codexAttributes(item);
  assignString(attributes, 'gen_ai.provider.name', stringField(item, 'model_provider'));
  assignNumber(
    attributes,
    'gen_ai.response.time_to_first_chunk',
    millisToSeconds(numberField(item, 'time_to_first_token_ms')),
  );

  if (itemType === 'item_completed') {
    const completedItem = objectField(item, 'item');
    if (Object.keys(completedItem).length === 0) return [];
    return eventsFromCodexRecord({
      ...input,
      payload: completedItem,
    });
  }

  if (itemType === 'message') {
    const role = roleFromValue(stringField(item, 'role'));
    const text = textFromCodexContent(item.content);
    if (!role || !text) return [];
    if (role === 'user' && isInjectedCodexUserContent(text)) {
      input.ctx.warnings.push(`Line ${input.lineNumber}: dropped Codex injected context message.`);
      return [];
    }
    return [
      buildTranscriptEvent({
        id,
        parentId: null,
        kind: 'message',
        role,
        timestampMs,
        text,
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: usageFromRecord(item),
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  if (
    input.recordType === 'event_msg' &&
    (itemType === 'user_message' || itemType === 'agent_message')
  ) {
    const role: AgentTranscriptRole = itemType === 'user_message' ? 'user' : 'assistant';
    const text =
      stringField(item, 'message') ??
      textFromCodexContent(item.content) ??
      stringField(item, 'text');
    if (!text) return [];
    return [
      buildTranscriptEvent({
        id,
        parentId: null,
        kind: 'message',
        role,
        timestampMs,
        text,
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: usageFromRecord(item),
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  if (isCodexToolCall(itemType)) {
    const toolCallId = stringField(item, 'call_id') ?? stringField(item, 'id');
    return [
      buildTranscriptEvent({
        id,
        parentId: null,
        kind: 'tool_call',
        role: 'assistant',
        timestampMs,
        text: null,
        toolName: codexToolName(itemType, item),
        toolCallId,
        toolArguments: sanitizeTranscriptValue(
          codexToolArguments(itemType, item),
          input.ctx.sanitization,
        ),
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: {},
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  if (isCodexToolOutput(itemType)) {
    const toolCallId = stringField(item, 'call_id') ?? stringField(item, 'id');
    return [
      buildTranscriptEvent({
        id,
        parentId: null,
        kind: 'tool_result',
        role: 'tool',
        timestampMs,
        text: stringValue(codexToolOutput(item)),
        toolName: codexToolName(itemType, item),
        toolCallId,
        toolResult: sanitizeTranscriptValue(codexToolOutput(item), input.ctx.sanitization),
        status: stringField(item, 'status') === 'failed' ? 'error' : 'ok',
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: {},
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  if (itemType === 'reasoning' || itemType === 'agent_reasoning') {
    const text =
      stringField(item, 'text') ??
      textFromCodexContent(item.summary) ??
      textFromCodexContent(item.content);
    if (!text) return [];
    return [
      buildTranscriptEvent({
        id,
        parentId: null,
        kind: 'reasoning',
        role: 'assistant',
        timestampMs,
        text,
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes,
        usage: usageFromRecord(item),
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  // Codex compaction records vary across rollout versions (`compaction`,
  // `compacted`, ...); match by name and retain the full sanitized payload so
  // the boundary and its summary survive regardless of field naming.
  if (itemType && /compact/i.test(itemType)) {
    return [
      buildTranscriptEvent({
        id: `${id}:lifecycle:context_compaction`,
        parentId: null,
        kind: 'lifecycle',
        lifecycleType: 'context_compaction',
        role: null,
        timestampMs,
        text:
          stringField(item, 'summary') ??
          stringField(item, 'message') ??
          textFromCodexContent(item.content),
        cwd: input.cwd,
        model,
        requestId,
        version: input.version,
        attributes: {
          ...attributes,
          'provon.lifecycle.type': 'context_compaction',
          'provon.transcript.record_type': itemType,
          'provon.transcript.record': sanitizeTranscriptValue(item, input.ctx.sanitization),
        },
        usage: {},
        lineNumber: input.lineNumber,
        context: input.ctx,
      }),
    ];
  }

  return [];
}

function codexMessageSource(
  recordType: string | null,
  payload: Record<string, unknown>,
): CodexMessageSource {
  const itemType = stringField(payload, 'type');
  if (recordType === 'response_item' && itemType === 'message') {
    return 'model-history';
  }
  if (recordType === 'event_msg' && (itemType === 'user_message' || itemType === 'agent_message')) {
    return 'visible';
  }
  if (recordType === 'event_msg' && itemType === 'item_completed') {
    const completedType = stringField(objectField(payload, 'item'), 'type');
    if (completedType === 'user_message' || completedType === 'agent_message') {
      return 'visible';
    }
  }
  return null;
}

function isInjectedCodexUserContent(text: string): boolean {
  const head = text.trimStart();
  return INJECTED_USER_PREFIXES.some((prefix) => head.startsWith(prefix));
}

function isCodexToolCall(type: string | null): boolean {
  return (
    type === 'function_call' ||
    type === 'custom_tool_call' ||
    type === 'web_search_call' ||
    type === 'tool_search_call'
  );
}

function isCodexToolOutput(type: string | null): boolean {
  return (
    type === 'function_call_output' ||
    type === 'custom_tool_call_output' ||
    type === 'web_search_end' ||
    type === 'tool_search_output' ||
    type === 'exec_command_end' ||
    type === 'patch_apply_end'
  );
}

function codexToolName(type: string | null, item: Record<string, unknown>): string | null {
  return (
    stringField(item, 'name') ??
    stringField(item, 'tool_name') ??
    (type === 'web_search_call' || type === 'web_search_end' ? 'web_search' : null) ??
    (type === 'tool_search_call' || type === 'tool_search_output' ? 'tool_search' : null) ??
    (type === 'exec_command_end' ? 'exec_command' : null) ??
    (type === 'patch_apply_end' ? 'apply_patch' : null)
  );
}

function codexToolArguments(type: string | null, item: Record<string, unknown>): unknown {
  if (type === 'function_call') return parseJsonString(item.arguments);
  return (
    parseJsonString(item.arguments) ??
    parseJsonString(item.args) ??
    parseJsonString(item.input) ??
    parseJsonString(item.query) ??
    null
  );
}

function codexToolOutput(item: Record<string, unknown>): unknown {
  return item.output ?? item.result ?? item.message ?? item.content ?? item;
}

function codexAttributes(item: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignUserAttributes(out, item);
  const responseId = stringField(item, 'id');
  if (responseId && stringField(item, 'type') === 'agent_message') {
    assignString(out, 'gen_ai.response.id', responseId);
  }
  return out;
}

function codexSessionMetaAttributes(
  payload: Record<string, unknown>,
  sanitization: TranscriptSanitizationOptions | undefined,
): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignUserAttributes(out, payload);
  assignString(out, 'gen_ai.provider.name', stringField(payload, 'model_provider'));
  assignString(out, 'gen_ai.agent.version', stringField(payload, 'cli_version'));
  const baseInstructions = stringField(objectField(payload, 'base_instructions'), 'text');
  if (baseInstructions) {
    out['gen_ai.system_instructions'] = [
      { type: 'text', content: sanitizeTranscriptValue(baseInstructions, sanitization) },
    ];
  }
  if (Array.isArray(payload.dynamic_tools)) {
    out['gen_ai.tool.definitions'] = sanitizeTranscriptValue(payload.dynamic_tools, sanitization);
  }
  return out;
}

function codexTurnContextAttributes(payload: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignString(out, 'gen_ai.request.model', stringField(payload, 'model'));
  return out;
}

function codexTokenCountAttributes(payload: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  const info = objectField(payload, 'info');
  const total = objectField(info, 'total_token_usage');
  assignNumber(out, 'gen_ai.usage.input_tokens', numberField(total, 'input_tokens'));
  assignNumber(out, 'gen_ai.usage.output_tokens', numberField(total, 'output_tokens'));
  assignNumber(
    out,
    'gen_ai.usage.reasoning.output_tokens',
    numberField(total, 'reasoning_output_tokens'),
  );
  assignNumber(
    out,
    'gen_ai.usage.cache_read.input_tokens',
    numberField(total, 'cached_input_tokens'),
  );
  return out;
}

function textFromCodexContent(value: unknown): string | null {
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
    const text =
      stringField(record, 'text') ??
      stringField(record, 'content') ??
      stringField(record, 'output_text') ??
      stringField(record, 'input_text');
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function usageFromRecord(record: Record<string, unknown>): AgentTranscriptTokenUsage {
  const usage = objectField(record, 'usage');
  return {
    ...(integerField(usage, 'input_tokens') !== null
      ? { inputTokens: integerField(usage, 'input_tokens')! }
      : {}),
    ...(integerField(usage, 'output_tokens') !== null
      ? { outputTokens: integerField(usage, 'output_tokens')! }
      : {}),
    ...(integerField(usage, 'reasoning_output_tokens') !== null
      ? { reasoningOutputTokens: integerField(usage, 'reasoning_output_tokens')! }
      : {}),
  };
}

function parseJsonLine(
  line: string,
  lineNumber: number,
  warnings: string[],
): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      warnings.push(`Line ${lineNumber}: expected a JSON object.`);
      return null;
    }
    return value as Record<string, unknown>;
  } catch (error) {
    warnings.push(`Line ${lineNumber}: invalid JSON (${errorMessage(error)}).`);
    return null;
  }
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

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberField(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function millisToSeconds(value: number | null): number | null {
  return value === null ? null : value / 1000;
}

function assignNumber(target: Record<string, JsonValue>, key: string, value: number | null): void {
  if (value !== null) target[key] = value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
