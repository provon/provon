import type { JsonValue } from '@provon/telemetry-schema/json';
import {
  buildTranscriptEvent,
  normalizeTranscriptEvents,
  objectField,
  stringField,
  timestampMsFromValue,
  type TranscriptEventContext,
} from './transcript-event.js';
import {
  canonicalRecordKey,
  deriveTranscriptTraceId,
  recordItemId,
  transcriptConversationId,
  transcriptSessionIdFromPath,
} from './ids.js';
import type { AgentTranscript, AgentTranscriptEvent } from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseCursorTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

/**
 * Cursor-compatible CLI transcripts: one `{role, message: {content: [...]}}`
 * line per message, with Anthropic-style content blocks and no timestamp or
 * session fields (identity comes from `agent-transcripts/<id>/<id>.jsonl`).
 */
export function isCursorTranscriptRecord(record: Record<string, unknown>): boolean {
  const role = stringField(record, 'role');
  if (!role) return false;
  if (typeof record.type === 'string') return false;
  const message = objectField(record, 'message');
  if (!message || typeof message.role === 'string') return false;
  return typeof message.content === 'string' || Array.isArray(message.content);
}

export function isCursorTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /[\\/]agent-transcripts[\\/]/i.test(filePath);
}

export function parseCursorTranscript(input: ParseCursorTranscriptInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  let sessionId: string | null = null;

  for (const { record, lineNumber, rawLine } of lines) {
    sessionId ??= stringField(record, 'sessionId') ?? stringField(record, 'conversationId');
    const role = stringField(record, 'role');
    const message = objectField(record, 'message');
    const content = message?.content ?? record.content;
    const timestampMs = timestampMsFromValue(
      record.timestamp ?? message?.timestamp ?? record.createdAt,
    );
    const model = stringField(message, 'model') ?? stringField(record, 'model');
    const recordKey = canonicalRecordKey(stringField(record, 'uuid'), rawLine);
    const parentId = stringField(record, 'parentUuid') ?? stringField(record, 'parentId');
    const baseAttributes: Record<string, JsonValue> = {};
    assignResponseId(baseAttributes, message);

    if (role === 'assistant') {
      const reasoning = reasoningBlocks(content);
      reasoning.forEach((text, index) => {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'reasoning', index),
            parentId,
            kind: 'reasoning',
            role: 'assistant',
            timestampMs,
            text,
            cwd: null,
            model,
            requestId: null,
            version: null,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      });
      const text = textContent(content);
      if (text) {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordKey,
            parentId,
            kind: 'message',
            role: 'assistant',
            timestampMs,
            text,
            cwd: null,
            model,
            requestId: null,
            version: null,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      }
      const toolBlocks = typedBlocks(content, 'tool_use');
      toolBlocks.forEach((block, index) => {
        const name = stringField(block, 'name');
        if (!name) return;
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'tool-call', index),
            parentId: recordKey,
            kind: 'tool_call',
            role: 'assistant',
            timestampMs,
            text: null,
            toolName: name,
            toolCallId: stringField(block, 'id'),
            toolArguments: sanitizeTranscriptValue(
              block.input ?? block.arguments ?? null,
              input.sanitization,
            ),
            cwd: null,
            model,
            requestId: null,
            version: null,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      });
      continue;
    }

    if (role === 'user' || role === 'tool') {
      const text = role === 'user' ? textContent(content) : null;
      if (text) {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordKey,
            parentId,
            kind: 'message',
            role: 'user',
            timestampMs,
            text,
            cwd: null,
            model,
            requestId: null,
            version: null,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      }
      const resultBlocks = typedBlocks(content, 'tool_result');
      let resultIndex = 0;
      for (const block of resultBlocks) {
        const result = block.content ?? block.result ?? null;
        const resultText = typeof result === 'string' ? result : textContent(result);
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'tool-result', resultIndex),
            parentId,
            kind: 'tool_result',
            role: 'tool',
            timestampMs,
            text: resultText,
            toolName: stringField(block, 'name'),
            toolCallId: stringField(block, 'tool_use_id') ?? stringField(block, 'toolUseId'),
            toolResult: sanitizeTranscriptValue(result, input.sanitization),
            status: block.is_error === true ? 'error' : 'ok',
            cwd: null,
            model,
            requestId: null,
            version: null,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
        resultIndex += 1;
      }
    }
  }

  const resolvedSessionId =
    sessionId ??
    transcriptSessionIdFromPath('cursor', input.filePath) ??
    input.fallbackSessionId ??
    'unknown';
  const normalized = normalizeTranscriptEvents(events, {
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source: 'cursor',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('cursor', resolvedSessionId),
    traceId: deriveTranscriptTraceId('cursor', resolvedSessionId),
    projectPath: null,
    cwd: null,
    startedAtMs: normalized.startedAtMs,
    endedAtMs: normalized.endedAtMs,
    sourceFiles: input.filePath ? [input.filePath] : [],
    attributes: {},
    events: normalized.events,
    warnings,
  };
}

function assignResponseId(
  target: Record<string, JsonValue>,
  message: Record<string, unknown> | null,
): void {
  const responseId = stringField(message, 'id') ?? stringField(message, 'responseId');
  if (responseId) target['gen_ai.response.id'] = responseId;
}

function textContent(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const block of value) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const record = block as Record<string, unknown>;
    const type = stringField(record, 'type');
    if (type === 'tool_use' || type === 'tool_result' || type === 'thinking') continue;
    const text = stringField(record, 'text') ?? stringField(record, 'content');
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

function reasoningBlocks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const block of value) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const record = block as Record<string, unknown>;
    if (stringField(record, 'type') !== 'thinking') continue;
    const text = stringField(record, 'thinking') ?? stringField(record, 'text');
    if (text) out.push(text);
  }
  return out;
}

function typedBlocks(value: unknown, type: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  const out: Record<string, unknown>[] = [];
  for (const block of value) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const record = block as Record<string, unknown>;
    if (stringField(record, 'type') === type) out.push(record);
  }
  return out;
}

function parseJsonl(text: string, warnings: string[]): ParsedLine[] {
  const out: ParsedLine[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    if (!rawLine.trim()) continue;
    try {
      const parsed = JSON.parse(rawLine) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      out.push({
        record: parsed as Record<string, unknown>,
        lineNumber: index + 1,
        rawLine: rawLine.trim(),
      });
    } catch {
      warnings.push(`Line ${index + 1}: invalid JSON.`);
    }
  }
  return out;
}
