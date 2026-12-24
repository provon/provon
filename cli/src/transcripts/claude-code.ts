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
import {
  canonicalRecordKey,
  deriveTranscriptTraceId,
  recordItemId,
  transcriptConversationId,
} from './ids.js';
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptLifecycleType,
  AgentTranscriptSource,
  AgentTranscriptTokenUsage,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseClaudeCodeJsonlInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  sanitization?: TranscriptSanitizationOptions;
  fallbackSessionId?: string;
  /** Host attribution for Claude-compatible transcripts (Claude Code, MiniMax compatible, ...). */
  source?: AgentTranscriptSource;
  /**
   * Field-level record dialect: Claude Code uses `uuid`/`parentUuid` and an
   * Anthropic message block stream; Droid uses `id`/`parentId` with
   * `type: "message"` wrappers around the same block shapes.
   */
  recordFormat?: 'claude-code' | 'droid';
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
  rawLine: string;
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
  'session_start',
  'agent_turn_outcome',
  'agent_turn_figures',
]);

export function parseClaudeCodeJsonlTranscript(input: ParseClaudeCodeJsonlInput): AgentTranscript {
  const source = input.source ?? 'claude-code';
  const recordFormat = input.recordFormat ?? 'claude-code';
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
  let fallbackCwd: string | null = null;

  const parsedLines: ParsedClaudeLine[] = [];
  const lines = input.text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (!line || line.trim().length === 0) continue;

    const parsed = parseJsonLine(line, lineNumber, warnings);
    if (!parsed) continue;
    parsedLines.push({ record: parsed, lineNumber, rawLine: line.trim() });
  }

  const identity =
    recordFormat === 'droid'
      ? droidIdentityFromRecords(
          parsedLines.map(({ record }) => record),
          input.filePath,
        )
      : identityFromClaudeRecords(
          parsedLines.map(({ record }) => record),
          input.filePath,
        );
  if (recordFormat === 'droid') {
    for (const { record } of parsedLines) {
      if (stringField(record, 'type') === 'session_start') {
        fallbackCwd ??= stringField(record, 'cwd');
        break;
      }
    }
  }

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

  for (const { record: parsed, lineNumber, rawLine } of parsedLines) {
    const type = stringField(parsed, 'type');
    const hostRecordId =
      stringField(parsed, 'uuid') ?? (recordFormat === 'droid' ? stringField(parsed, 'id') : null);
    const recordKey = canonicalRecordKey(hostRecordId, rawLine);
    if (parsed.isSidechain === true && !identity.standaloneSidechain) {
      warnings.push(`Line ${lineNumber}: dropped Claude Code sidechain record.`);
      continue;
    }
    // Shape-changing records (compaction, permission mode) are not chat
    // messages but must remain visible in the trace as lifecycle spans.
    const lifecycleEvent = lifecycleEventFromClaudeRecord(parsed, lineNumber, ctx, recordKey);
    if (lifecycleEvent) events.push(lifecycleEvent);
    if (type && TRANSPORT_TYPES.has(type)) continue;
    const parsedSessionId =
      identity.standaloneAgentId ??
      identity.recordSessionId ??
      (recordFormat === 'droid' ? null : stringField(parsed, 'sessionId')) ??
      input.fallbackSessionId ??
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

    events.push(
      ...eventsFromClaudeLine(
        parsed,
        lineNumber,
        ctx,
        toolNamesById,
        recordKey,
        recordFormat === 'droid' ? fallbackCwd : null,
      ),
    );
  }

  const resolvedSessionId =
    sessionId ?? input.fallbackSessionId ?? inferSessionIdFromPath(input.filePath) ?? 'unknown';
  const normalized = normalizeTranscriptEvents(events, {
    cwd: cwd ?? fallbackCwd,
    version: null,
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
    projectPath: projectPath ?? fallbackCwd,
    cwd: cwd ?? fallbackCwd,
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
  recordKey: string = `line-${lineNumber}`,
  fallbackCwd: string | null = null,
): AgentTranscriptEvent[] {
  const type = stringField(record, 'type');
  const message = objectField(record, 'message');
  const rawRole = stringField(message, 'role') ?? type;
  const role = roleFromValue(rawRole === 'model' ? 'assistant' : rawRole);
  const timestampMs = timestampMsFromValue(record.timestamp);
  const parentId = stringField(record, 'parentUuid') ?? stringField(record, 'parentId');
  const cwd = stringField(record, 'cwd') ?? fallbackCwd;
  const model =
    stringField(message, 'model') ??
    stringField(message, 'modelId') ??
    stringField(record, 'model');
  const requestId = stringField(record, 'requestId');
  const version = stringField(record, 'version');
  const baseAttributes = lineAttributes(record);
  assignString(baseAttributes, 'gen_ai.response.id', stringField(message, 'id'));
  attachCompactionAttributes(baseAttributes, record, message);
  const stopReason = stringField(message, 'stop_reason') ?? stringField(message, 'stopReason');
  if (stopReason) baseAttributes['gen_ai.response.finish_reasons'] = [stopReason];
  const usage = usageFromMessage(message);
  const out: AgentTranscriptEvent[] = [];

  // Qwen Code stores message blocks under `message.parts` rather than
  // `message.content`; the text/thought part shapes otherwise match.
  const content = message.content ?? record.content ?? message.parts;
  const text = textFromMessageContent(content);
  const reasoningParts = reasoningPartsFromContent(content);
  for (let index = 0; index < reasoningParts.length; index += 1) {
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: recordItemId(recordKey, 'reasoning', index),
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
        id: recordKey,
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
        id: recordItemId(recordKey, 'tool-call', index),
        parentId: recordKey,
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
        id: recordItemId(recordKey, 'tool-result', index),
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

  if (out.length === 0 && type && type !== 'message') {
    out.push(
      buildTranscriptEvent({
        lineNumber,
        id: recordKey,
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

  for (const event of out) event.recordKey = recordKey;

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

/**
 * A compaction summary arrives as a machine-authored user turn carrying
 * `isCompactSummary` and/or `compactMetadata` (trigger + token counts). The
 * summary text stays on the message span; this adds the structured boundary
 * facts so compaction is queryable without re-reading the raw record.
 */
function attachCompactionAttributes(
  attributes: Record<string, JsonValue>,
  record: Record<string, unknown>,
  message: Record<string, unknown>,
): void {
  const metadata =
    recordField(record, 'compactMetadata') ?? recordField(message, 'compactMetadata');
  if (record.isCompactSummary !== true && !metadata) return;
  attributes['provon.compaction.summary'] = true;
  if (!metadata) return;
  assignString(attributes, 'provon.compaction.trigger', stringField(metadata, 'trigger'));
  const preTokens = firstIntegerField(metadata, ['preTokens', 'pre_tokens']);
  if (preTokens !== null) attributes['provon.compaction.pre_tokens'] = preTokens;
  const postTokens = firstIntegerField(metadata, ['postTokens', 'post_tokens']);
  if (postTokens !== null) attributes['provon.compaction.post_tokens'] = postTokens;
}

function recordField(
  record: Record<string, unknown> | null | undefined,
  key: string,
): Record<string, unknown> | null {
  const value = record?.[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Project a non-conversational transcript record that changes conversation
 * shape (compaction summary / compact boundary / permission mode) into a
 * lifecycle event. The complete sanitized record is retained under
 * `provon.transcript.record`; known fields are flattened for direct queries.
 */
function lifecycleEventFromClaudeRecord(
  record: Record<string, unknown>,
  lineNumber: number,
  ctx: ParseContext,
  recordKey: string,
): AgentTranscriptEvent | null {
  const type = stringField(record, 'type');
  const subtype = stringField(record, 'subtype');
  let lifecycleType: AgentTranscriptLifecycleType | null = null;
  if (type === 'summary') lifecycleType = 'context_compaction';
  else if (type === 'system' && subtype === 'compact_boundary')
    lifecycleType = 'compaction_boundary';
  else if (type === 'permission-mode') lifecycleType = 'permission_mode';
  if (!lifecycleType) return null;

  const id = `${recordKey}:lifecycle:${lifecycleType}`;
  const text =
    stringField(record, 'summary') ??
    stringField(record, 'permissionMode') ??
    stringField(record, 'mode') ??
    null;
  const attributes: Record<string, JsonValue> = {
    'provon.lifecycle.type': lifecycleType,
    'provon.transcript.record_type': type ?? 'unknown',
    'provon.transcript.record': sanitizeTranscriptValue(record, ctx.sanitization),
  };
  attachCompactionAttributes(attributes, record, {});
  assignString(attributes, 'provon.permission.mode', stringField(record, 'permissionMode'));

  return buildTranscriptEvent({
    lineNumber,
    id,
    recordKey,
    parentId: stringField(record, 'parentUuid'),
    kind: 'lifecycle',
    lifecycleType,
    role: null,
    timestampMs: timestampMsFromValue(record.timestamp),
    text,
    cwd: stringField(record, 'cwd'),
    model: null,
    requestId: stringField(record, 'requestId'),
    version: stringField(record, 'version'),
    attributes,
    usage: {},
    context: ctx,
  });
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
    if (record.thought === true) continue;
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
    if (stringField(record, 'type') !== 'thinking' && record.thought !== true) continue;
    const text = stringField(record, 'thinking') ?? stringField(record, 'text');
    if (text) out.push(text);
  }
  return out;
}

/**
 * Every content block typed `tool_use`, in document order. This full sequence
 * is the index basis for `<recordKey>:tool-call:<i>` item ids: consumers that
 * omit blocks (the bounded guard delta skips unnamed calls) must number against
 * these canonical indices so their stable ids stay equal to the trace spans.
 */
export function listClaudeToolUseBlocks(content: unknown): Record<string, unknown>[] {
  return listTypedBlocks(content, 'tool_use');
}

/**
 * Every content block typed `tool_result`, in document order. Counts blocks
 * even without a usable `tool_use_id`, matching the trace projection's ordinal
 * assignment so a preceding id-less result cannot shift later item ids.
 */
export function listClaudeToolResultBlocks(content: unknown): Record<string, unknown>[] {
  return listTypedBlocks(content, 'tool_result');
}

function listTypedBlocks(content: unknown, type: string): Record<string, unknown>[] {
  if (!Array.isArray(content)) return [];
  const blocks: Record<string, unknown>[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const record = part as Record<string, unknown>;
    if (stringField(record, 'type') === type) blocks.push(record);
  }
  return blocks;
}

function toolCallsFromContent(
  value: unknown,
  sanitization: TranscriptSanitizationOptions | undefined,
): ToolCallPart[] {
  return listClaudeToolUseBlocks(value).map((record) => ({
    id: stringField(record, 'id'),
    name: stringField(record, 'name'),
    input: sanitizeTranscriptValue(record.input ?? null, sanitization),
  }));
}

function toolResultsFromContent(
  value: unknown,
  topLevelToolResult: unknown,
  sanitization: TranscriptSanitizationOptions | undefined,
): ToolResultPart[] {
  const out: ToolResultPart[] = [];
  for (const record of listClaudeToolResultBlocks(value)) {
    const result = topLevelToolResult ?? toolResultContent(record.content) ?? null;
    out.push({
      toolCallId: stringField(record, 'tool_use_id') ?? stringField(record, 'toolUseId'),
      result: sanitizeTranscriptValue(result, sanitization),
      isError: booleanField(record, 'is_error') ?? booleanField(record, 'isError') ?? false,
    });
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
  /**
   * Session id carried by the transcript records themselves. Excludes the
   * filename fallback so the guard does not let a temporary file name such as
   * `transcript.jsonl` override the hook payload's session id.
   */
  recordSessionId: string | null;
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
  let sessionId: string | null = standaloneAgentId;
  for (const record of records) {
    if (sessionId) break;
    sessionId ??= stringField(record, 'sessionId');
  }
  return {
    standaloneSidechain,
    standaloneAgentId,
    recordSessionId: sessionId,
    resolvedSessionId: sessionId ?? inferSessionIdFromPath(filePath) ?? 'unknown',
  };
}

function droidIdentityFromRecords(
  records: readonly Record<string, unknown>[],
  filePath: string | undefined,
): ClaudeCodeIdentity {
  let recordSessionId: string | null = null;
  for (const record of records) {
    if (stringField(record, 'type') !== 'session_start') continue;
    recordSessionId = stringField(record, 'id');
    if (recordSessionId) break;
  }
  return {
    standaloneSidechain: false,
    standaloneAgentId: null,
    recordSessionId,
    resolvedSessionId: recordSessionId ?? inferSessionIdFromPath(filePath) ?? 'unknown',
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
