import type { JsonValue } from '@provon/telemetry-schema/json';
import {
  buildTranscriptEvent,
  integerField,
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
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptTokenUsage,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseQwenTranscriptInput {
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
 * Qwen Code stores Claude-Code-shaped envelopes but keeps model content in
 * Gemini-style `message.parts` (`text`/`thought`/`functionCall`/
 * `functionResponse`) and writes tool results as `type: "tool_result"`.
 */
export function isQwenTranscriptRecord(record: Record<string, unknown>): boolean {
  const message = objectField(record, 'message');
  if (message && Array.isArray(message.parts)) return true;
  const type = stringField(record, 'type');
  return (
    typeof record.provenance === 'string' &&
    (type === 'user' || type === 'assistant' || type === 'system' || type === 'tool_result')
  );
}

export function isQwenTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /[\\/]\.qwen(?:-code)?[\\/]/i.test(filePath);
}

/** Record-carried Qwen session id (`sessionId`), or null when absent. */
export function readQwenSessionIdFromText(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as unknown;
      const sessionId = stringField(asRecord(record), 'sessionId');
      if (sessionId) return sessionId;
    } catch {
      // Ignore partial lines; every complete Qwen record carries sessionId.
    }
  }
  return null;
}

export function parseQwenTranscript(input: ParseQwenTranscriptInput): AgentTranscript {
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const warnings: string[] = [];
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  let sessionId: string | null = null;
  let cwd: string | null = null;
  let version: string | null = null;

  const toolNamesById = new Map<string, string>();
  for (const { record } of lines) {
    for (const part of qwenParts(record)) {
      const call = objectField(part, 'functionCall');
      const id = stringField(call, 'id');
      const name = stringField(call, 'name');
      if (id && name) toolNamesById.set(id, name);
    }
  }

  for (const { record, lineNumber, rawLine } of lines) {
    sessionId ??= stringField(record, 'sessionId');
    cwd ??= stringField(record, 'cwd');
    version ??= stringField(record, 'version');
    const type = stringField(record, 'type');
    const message = objectField(record, 'message');
    const recordKey = canonicalRecordKey(
      stringField(record, 'uuid') ?? stringField(record, 'id'),
      rawLine,
    );
    const parentId = stringField(record, 'parentUuid') ?? stringField(record, 'parentId');
    const timestampMs = timestampMsFromValue(record.timestamp ?? record.createdAt ?? record.time);
    const model =
      stringField(record, 'model') ??
      stringField(record, 'modelId') ??
      stringField(message, 'model');
    const usage = qwenUsage(record);
    const baseAttributes: Record<string, JsonValue> = {};
    const parts = qwenParts(record);

    if (type === 'tool_result') {
      const toolCallResult = objectField(record, 'toolCallResult');
      const functionResponses = parts
        .map((part) => objectField(part, 'functionResponse'))
        .filter((part): part is Record<string, unknown> => part !== null);
      const results =
        functionResponses.length > 0
          ? functionResponses
          : [
              {
                id:
                  stringField(toolCallResult, 'callId') ??
                  stringField(record, 'toolCallId') ??
                  null,
                response: toolCallResult?.resultDisplay ?? toolCallResult ?? null,
              },
            ];
      results.forEach((responsePart, index) => {
        const callId = stringField(responsePart, 'id') ?? stringField(toolCallResult, 'callId');
        const name =
          stringField(responsePart, 'name') ??
          (callId ? (toolNamesById.get(callId) ?? null) : null);
        const response = responsePart.response ?? null;
        const responseRecord = objectField(responsePart, 'response');
        const isError =
          stringField(toolCallResult, 'status') === 'error' ||
          stringField(toolCallResult, 'errorType') !== null ||
          (responseRecord !== null && responseRecord.error !== undefined);
        const resultText = qwenToolResultText(response);
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'tool-result', index),
            parentId,
            kind: 'tool_result',
            role: 'tool',
            timestampMs,
            text: resultText,
            toolName: name,
            toolCallId: callId,
            toolResult: sanitizeTranscriptValue(response, input.sanitization),
            status: isError ? 'error' : 'ok',
            cwd,
            model,
            requestId: null,
            version,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      });
      continue;
    }

    const role =
      type === 'assistant' || stringField(message, 'role') === 'model'
        ? 'assistant'
        : type === 'system'
          ? 'system'
          : type === 'user'
            ? 'user'
            : null;
    if (!role) continue;

    const textParts: string[] = [];
    const reasoningParts: string[] = [];
    for (const part of parts) {
      if (typeof part.text !== 'string') continue;
      if (part.thought === true) reasoningParts.push(part.text);
      else textParts.push(part.text);
    }
    const text = textParts.length > 0 ? textParts.join('\n') : null;
    const hasToolCall = parts.some((part) => {
      const call = objectField(part, 'functionCall');
      return Boolean(call && stringField(call, 'name'));
    });
    const usageOwner = text
      ? 'message'
      : reasoningParts.length > 0
        ? 'reasoning'
        : hasToolCall
          ? 'tool_call'
          : null;
    reasoningParts.forEach((reasoning, index) => {
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordItemId(recordKey, 'reasoning', index),
          parentId,
          kind: 'reasoning',
          role: 'assistant',
          timestampMs,
          text: reasoning,
          cwd,
          model,
          requestId: null,
          version,
          attributes: baseAttributes,
          usage: usageOwner === 'reasoning' && index === 0 ? usage : {},
          context: ctx,
        }),
      );
    });
    if (text) {
      events.push(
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
          requestId: null,
          version,
          attributes: baseAttributes,
          usage,
          context: ctx,
        }),
      );
    }
    let toolIndex = 0;
    for (const part of parts) {
      const call = objectField(part, 'functionCall');
      if (!call) continue;
      const name = stringField(call, 'name');
      if (!name) continue;
      const args = call.args ?? call.arguments ?? call.input ?? null;
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordItemId(recordKey, 'tool-call', toolIndex),
          parentId: recordKey,
          kind: 'tool_call',
          role: 'assistant',
          timestampMs,
          text: null,
          toolName: name,
          toolCallId: stringField(call, 'id'),
          toolArguments: sanitizeTranscriptValue(args, input.sanitization),
          cwd,
          model,
          requestId: null,
          version,
          attributes: baseAttributes,
          usage: usageOwner === 'tool_call' && toolIndex === 0 ? usage : {},
          context: ctx,
        }),
      );
      toolIndex += 1;
    }
  }

  const resolvedSessionId =
    sessionId ??
    input.fallbackSessionId ??
    transcriptSessionIdFromPath('qwen', input.filePath) ??
    'unknown';
  const normalized = normalizeTranscriptEvents(events, {
    cwd,
    version,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source: 'qwen',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('qwen', resolvedSessionId),
    traceId: deriveTranscriptTraceId('qwen', resolvedSessionId),
    projectPath: cwd,
    cwd,
    startedAtMs: normalized.startedAtMs,
    endedAtMs: normalized.endedAtMs,
    sourceFiles: input.filePath ? [input.filePath] : [],
    attributes: {},
    events: normalized.events,
    warnings,
  };
}

function qwenParts(record: Record<string, unknown>): Record<string, unknown>[] {
  const message = objectField(record, 'message');
  const parts = message?.parts;
  if (!Array.isArray(parts)) return [];
  return parts.filter(
    (part): part is Record<string, unknown> =>
      Boolean(part) && typeof part === 'object' && !Array.isArray(part),
  );
}

function qwenUsage(record: Record<string, unknown>): AgentTranscriptTokenUsage {
  const usage = objectField(record, 'usageMetadata');
  if (!usage) return {};
  const inputTokens = integerField(usage, 'promptTokenCount');
  const outputTokens = integerField(usage, 'candidatesTokenCount');
  const reasoningOutputTokens = integerField(usage, 'thoughtsTokenCount');
  const cacheReadInputTokens = integerField(usage, 'cachedContentTokenCount');
  return {
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== null ? { reasoningOutputTokens } : {}),
    ...(cacheReadInputTokens !== null ? { cacheReadInputTokens } : {}),
  };
}

function qwenToolResultText(response: unknown): string | null {
  if (typeof response === 'string') return response;
  const record = asRecord(response);
  if (!record) return null;
  if (typeof record.output === 'string') return record.output;
  if (typeof record.error === 'string') return record.error;
  if (typeof record.text === 'string') return record.text;
  const nested = objectField(record, 'response');
  if (typeof nested?.output === 'string') return nested.output;
  if (typeof nested?.error === 'string') return nested.error;
  const display = objectField(record, 'resultDisplay');
  if (typeof display?.output === 'string') return display.output;
  if (typeof display?.text === 'string') return display.text;
  return null;
}

function parseJsonl(text: string, warnings: string[]): ParsedLine[] {
  const out: ParsedLine[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    if (!rawLine.trim()) continue;
    try {
      const parsed = JSON.parse(rawLine) as unknown;
      const record = asRecord(parsed);
      if (!record) continue;
      out.push({ record, lineNumber: index + 1, rawLine: rawLine.trim() });
    } catch {
      warnings.push(`Line ${index + 1}: invalid JSON.`);
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
