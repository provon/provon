import type { JsonValue } from '@provon/telemetry-schema/json';
import {
  assignString,
  assignUserAttributes,
  booleanField,
  buildTranscriptEvent,
  firstIntegerField,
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
  AgentTranscriptTokenUsage,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseClaudeCodeJsonlInput {
  text: string;
  filePath?: string;
  sanitization?: TranscriptSanitizationOptions;
}

type ParseContext = TranscriptEventContext;

interface ToolCallPart {
  id: string | null;
  name: string | null;
  input: JsonValue | null;
}

interface ToolResultPart {
  toolCallId: string | null;
  result: JsonValue | null;
  isError: boolean;
}

interface ParsedClaudeLine {
  record: Record<string, unknown>;
  lineNumber: number;
}

const TRANSPORT_TYPES = new Set([
  'progress',
  'queue-operation',
  'file-history-snapshot',
  'summary',
  'system',
  'pr-link',
  'last-prompt',
  'custom-title',
  'ai-title',
  'agent-name',
  'permission-mode',
  'attachment',
  'mode',
]);

export function parseClaudeCodeJsonlTranscript(input: ParseClaudeCodeJsonlInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: ParseContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const events: AgentTranscriptEvent[] = [];
  const sourceFiles = input.filePath ? [input.filePath] : [];
  let sessionId: string | null = null;
  let projectPath: string | null = null;
  let cwd: string | null = null;

  const parsedLines: ParsedClaudeLine[] = [];
  const lines = input.text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line || line.trim().length === 0) continue;

    const parsed = parseJsonLine(line, lineNumber, warnings);
    if (!parsed) continue;
    parsedLines.push({ record: parsed, lineNumber });
  }

  const identity = identityFromClaudeRecords(
    parsedLines.map(({ record }) => record),
    input.filePath,
  );

  // Claude records the tool name on the assistant `tool_use` block and only the
  // id on the later user `tool_result`. Join them file-wide so result events
  // (and the error/repetition detectors keyed on the failed result) carry the
  // tool name instead of an id-only node.
  const toolNamesById = new Map<string, string>();
  for (const { record } of parsedLines) {
    const content = objectField(record, 'message')?.content ?? record.content;
    for (const call of toolCallsFromContent(content, ctx.sanitization)) {
      if (call.id && call.name) toolNamesById.set(call.id, call.name);
    }
  }

  for (const { record: parsed, lineNumber } of parsedLines) {
    const type = stringField(parsed, 'type');
    if (parsed.isSidechain === true && !identity.standaloneSidechain) {
      warnings.push(`Line ${lineNumber}: dropped Claude Code sidechain record.`);
      continue;
    }
    if (type && TRANSPORT_TYPES.has(type)) continue;
    const parsedSessionId =
      identity.standaloneAgentId ??
      stringField(parsed, 'sessionId') ??
      inferSessionIdFromPath(input.filePath);
    if (parsedSessionId) sessionId ??= parsedSessionId;
    const lineCwd = stringField(parsed, 'cwd');
    if (lineCwd) {
      cwd ??= lineCwd;
      projectPath ??= lineCwd;
    }

    if (isNoiseUserRecord(parsed)) {
      warnings.push(`Line ${lineNumber}: dropped Claude Code noise user record.`);
      continue;
    }

    events.push(...eventsFromClaudeLine(parsed, lineNumber, ctx, toolNamesById));
  }

  const resolvedSessionId = sessionId ?? inferSessionIdFromPath(input.filePath) ?? 'unknown';
  const normalized = normalizeTranscriptEvents(events);
  const conversationId = transcriptConversationId('claude-code', resolvedSessionId);

  return {
    source: 'claude-code',
    sessionId: resolvedSessionId,
    conversationId,
    traceId: deriveTranscriptTraceId('claude-code', resolvedSessionId),
    projectPath,
    cwd,
    startedAtMs: normalized.startedAtMs,
    endedAtMs: normalized.endedAtMs,
    sourceFiles,
    attributes: {},
    events: normalized.events,
    warnings,
  };
}

function eventsFromClaudeLine(
  record: Record<string, unknown>,
  lineNumber: number,
  ctx: ParseContext,
  toolNamesById: ReadonlyMap<string, string> = new Map(),
): AgentTranscriptEvent[] {
  const type = stringField(record, 'type');
  const message = objectField(record, 'message');
  const role = roleFromValue(stringField(message, 'role') ?? type);
  const timestampMs = timestampMsFromValue(record.timestamp);
  const uuid = stringField(record, 'uuid') ?? `line-${lineNumber}`;
  const parentId = stringField(record, 'parentUuid');
  const cwd = stringField(record, 'cwd');
  const model = stringField(message, 'model') ?? stringField(record, 'model');
  const requestId = stringField(record, 'requestId');
  const version = stringField(record, 'version');
  const baseAttributes = lineAttributes(record);
  assignString(baseAttributes, 'gen_ai.response.id', stringField(message, 'id'));
  const stopReason = stringField(message, 'stop_reason') ?? stringField(message, 'stopReason');
  if (stopReason) baseAttributes['gen_ai.response.finish_reasons'] = [stopReason];
  const usage = usageFromMessage(message);
  const out: AgentTranscriptEvent[] = [];

  const content = message.content ?? record.content;
  const text = textFromMessageContent(content);
  const reasoningParts = reasoningPartsFromContent(content);
  for (let index = 0; index < reasoningParts.length; index += 1) {
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: `${uuid}:reasoning:${index}`,
        parentId,
        kind: 'reasoning',
        role: 'assistant',
        timestampMs,
        text: reasoningParts[index]!,
        cwd,
        model,
        requestId,
        version,
        attributes: baseAttributes,
        usage: text ? {} : usage,
        context: ctx,
      }),
    );
  }

  if (text && role) {
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: uuid,
        parentId,
        kind: 'message',
        role,
        timestampMs,
        text,
        cwd,
        model,
        requestId,
        version,
        attributes: baseAttributes,
        usage,
        context: ctx,
      }),
    );
  }

  const toolCalls = toolCallsFromContent(content, ctx.sanitization);
  for (let index = 0; index < toolCalls.length; index += 1) {
    const tool = toolCalls[index]!;
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: `${uuid}:tool-call:${index}`,
        parentId: uuid,
        kind: 'tool_call',
        role: 'assistant',
        timestampMs,
        text: null,
        toolName: tool.name,
        toolCallId: tool.id,
        toolArguments: tool.input,
        cwd,
        model,
        requestId,
        version,
        attributes: baseAttributes,
        usage: {},
        context: ctx,
      }),
    );
  }

  const topLevelToolResult = record.toolUseResult;
  const toolResults = toolResultsFromContent(content, topLevelToolResult, ctx.sanitization);
  for (let index = 0; index < toolResults.length; index += 1) {
    const tool = toolResults[index]!;
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: `${uuid}:tool-result:${index}`,
        parentId,
        kind: 'tool_result',
        role: 'tool',
        timestampMs,
        text: typeof tool.result === 'string' ? tool.result : null,
        toolCallId: tool.toolCallId,
        toolName: tool.toolCallId ? (toolNamesById.get(tool.toolCallId) ?? null) : null,
        toolResult: tool.result,
        status: tool.isError ? 'error' : 'ok',
        cwd,
        model,
        requestId,
        version,
        attributes: baseAttributes,
        usage: {},
        context: ctx,
      }),
    );
  }

  if (out.length === 0 && type) {
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: uuid,
        parentId,
        kind: 'unknown',
        role,
        timestampMs,
        text: null,
        cwd,
        model,
        requestId,
        version,
        attributes: baseAttributes,
        usage,
        context: ctx,
      }),
    );
  }

  return out;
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

function lineAttributes(record: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  assignUserAttributes(out, record);
  assignString(out, 'gen_ai.agent.version', stringField(record, 'version'));
  return out;
}

function textFromMessageContent(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;

  const textParts: string[] = [];
  for (const part of value) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const record = part as Record<string, unknown>;
    const type = stringField(record, 'type');
    if (type === 'thinking' || type === 'tool_use' || type === 'tool_result') continue;
    const text = stringField(record, 'text') ?? stringField(record, 'content');
    if (text) textParts.push(text);
    else if (type === 'image') textParts.push('[image]');
  }
  if (textParts.length > 0) return textParts.join('\n');
  return null;
}

function reasoningPartsFromContent(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const part of value) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const record = part as Record<string, unknown>;
    if (stringField(record, 'type') !== 'thinking') continue;
    const text = stringField(record, 'thinking') ?? stringField(record, 'text');
    if (text) out.push(text);
  }
  return out;
}

function toolCallsFromContent(
  value: unknown,
  sanitization: TranscriptSanitizationOptions | undefined,
): ToolCallPart[] {
  if (!Array.isArray(value)) return [];
  const out: ToolCallPart[] = [];
  for (const part of value) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const record = part as Record<string, unknown>;
    if (stringField(record, 'type') !== 'tool_use') continue;
    out.push({
      id: stringField(record, 'id'),
      name: stringField(record, 'name'),
      input: sanitizeTranscriptValue(record.input ?? null, sanitization),
    });
  }
  return out;
}

function toolResultsFromContent(
  value: unknown,
  topLevelToolResult: unknown,
  sanitization: TranscriptSanitizationOptions | undefined,
): ToolResultPart[] {
  const out: ToolResultPart[] = [];
  if (Array.isArray(value)) {
    for (const part of value) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
      const record = part as Record<string, unknown>;
      if (stringField(record, 'type') !== 'tool_result') continue;
      const result = topLevelToolResult ?? toolResultContent(record.content) ?? null;
      out.push({
        toolCallId: stringField(record, 'tool_use_id') ?? stringField(record, 'toolUseId'),
        result: sanitizeTranscriptValue(result, sanitization),
        isError: booleanField(record, 'is_error') ?? booleanField(record, 'isError') ?? false,
      });
    }
  }

  if (out.length === 0 && topLevelToolResult !== undefined) {
    const resultRecord =
      topLevelToolResult &&
      typeof topLevelToolResult === 'object' &&
      !Array.isArray(topLevelToolResult)
        ? (topLevelToolResult as Record<string, unknown>)
        : null;
    out.push({
      toolCallId:
        stringField(resultRecord, 'tool_use_id') ??
        stringField(resultRecord, 'toolUseId') ??
        stringField(resultRecord, 'id'),
      result: sanitizeTranscriptValue(topLevelToolResult, sanitization),
      isError:
        booleanField(resultRecord, 'is_error') ??
        booleanField(resultRecord, 'isError') ??
        stringField(resultRecord, 'status') === 'error',
    });
  }

  return out;
}

function toolResultContent(value: unknown): unknown {
  return textFromBlocks(value) ?? value;
}

function textFromBlocks(value: unknown): string | null {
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
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function isConversationalRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  const message = record.message;
  return (
    (type === 'user' || type === 'assistant') &&
    Boolean(message && typeof message === 'object' && !Array.isArray(message))
  );
}

function isNoiseUserRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  if (type !== 'user') return false;
  if (record.isMeta === true) return true;
  const message = objectField(record, 'message');
  const content = message.content ?? record.content;
  const text = textFromMessageContent(content);
  return Boolean(text?.trimStart().startsWith('<command-name>'));
}

function usageFromMessage(message: Record<string, unknown>): AgentTranscriptTokenUsage {
  const usage = objectField(message, 'usage');
  return {
    ...(firstIntegerField(usage, ['input_tokens', 'inputTokens']) !== null
      ? { inputTokens: firstIntegerField(usage, ['input_tokens', 'inputTokens'])! }
      : {}),
    ...(firstIntegerField(usage, ['output_tokens', 'outputTokens']) !== null
      ? { outputTokens: firstIntegerField(usage, ['output_tokens', 'outputTokens'])! }
      : {}),
    ...(firstIntegerField(usage, ['reasoning_output_tokens', 'reasoningOutputTokens']) !== null
      ? {
          reasoningOutputTokens: firstIntegerField(usage, [
            'reasoning_output_tokens',
            'reasoningOutputTokens',
          ])!,
        }
      : {}),
    ...(firstIntegerField(usage, ['cache_creation_input_tokens', 'cacheCreationInputTokens']) !==
    null
      ? {
          cacheCreationInputTokens: firstIntegerField(usage, [
            'cache_creation_input_tokens',
            'cacheCreationInputTokens',
          ])!,
        }
      : {}),
    ...(firstIntegerField(usage, ['cache_read_input_tokens', 'cacheReadInputTokens']) !== null
      ? {
          cacheReadInputTokens: firstIntegerField(usage, [
            'cache_read_input_tokens',
            'cacheReadInputTokens',
          ])!,
        }
      : {}),
  };
}

function inferSessionIdFromPath(path: string | undefined): string | null {
  if (!path) return null;
  const basename = path.split(/[\\/]/).at(-1);
  if (!basename) return null;
  const withoutExtension = basename.replace(/\.jsonl$/i, '');
  return withoutExtension.length > 0 ? withoutExtension : null;
}

export interface ClaudeCodeIdentity {
  /** True when every conversational record in the file is a sidechain. */
  standaloneSidechain: boolean;
  /** The single subagent id for a standalone sidechain transcript, else null. */
  standaloneAgentId: string | null;
  /** Resolved raw session id (never empty; `unknown` fallback). */
  resolvedSessionId: string;
}

/**
 * Authoritative Claude Code session identity for the whole transcript. The
 * standalone-sidechain decision depends on whether ANY main conversational
 * record exists in the file, so callers must scan every record rather than a
 * tail window. The guard hook reuses this to keep its eval conversationId
 * aligned with the id trace ingestion writes.
 */
export function resolveClaudeCodeIdentityFromText(
  text: string,
  filePath?: string,
): ClaudeCodeIdentity {
  const warnings: string[] = [];
  const records: Record<string, unknown>[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line || line.trim().length === 0) return;
    const parsed = parseJsonLine(line, index + 1, warnings);
    if (parsed) records.push(parsed);
  });
  return identityFromClaudeRecords(records, filePath);
}

function identityFromClaudeRecords(
  records: readonly Record<string, unknown>[],
  filePath: string | undefined,
): ClaudeCodeIdentity {
  const standaloneSidechain =
    records.some((record) => isConversationalRecord(record) && record.isSidechain === true) &&
    !records.some((record) => isConversationalRecord(record) && record.isSidechain !== true);
  const standaloneAgentIds = new Set(
    standaloneSidechain
      ? records
          .map((record) => stringField(record, 'agentId'))
          .filter((value): value is string => Boolean(value))
      : [],
  );
  if (standaloneAgentIds.size > 1) {
    throw new Error(`Claude Code subagent transcript contains multiple agent ids.`);
  }
  const standaloneAgentId = [...standaloneAgentIds][0] ?? null;
  let sessionId: string | null = null;
  for (const record of records) {
    const candidate =
      standaloneAgentId ?? stringField(record, 'sessionId') ?? inferSessionIdFromPath(filePath);
    if (candidate) sessionId ??= candidate;
  }
  return {
    standaloneSidechain,
    standaloneAgentId,
    resolvedSessionId: sessionId ?? inferSessionIdFromPath(filePath) ?? 'unknown',
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
