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

export interface ParseCopilotTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

const COPILOT_EVENT_TYPES = new Set([
  'session.start',
  'session.context_changed',
  'session.tool_baseline',
  'session.usage_record',
  'session.usage_checkpoint',
  'session.shutdown',
  'user.message',
  'system.message',
  'assistant.turn_start',
  'assistant.turn_end',
  'assistant.message',
  'tool.execution_start',
  'tool.execution_complete',
  'hook.start',
  'hook.end',
  'instruction.update',
]);

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

/**
 * Copilot CLI session event log (`session-state/<id>/events.jsonl`): every
 * record is `{type, data, id, timestamp, parentId}`; conversation content lives
 * in `user.message` / `assistant.message` / `tool.execution_*` events.
 */
export function isCopilotEventRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  if (!type || !COPILOT_EVENT_TYPES.has(type)) return false;
  if (!objectField(record, 'data')) return false;
  return typeof record.id === 'string' || typeof record.timestamp === 'string';
}

export function isCopilotTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /[\\/]session-state[\\/][^\\/]+[\\/]events\.jsonl$/i.test(filePath);
}

/** Session id recorded in `session.start.data.sessionId`, or null when absent. */
export function readCopilotSessionIdFromText(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as unknown;
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      const row = record as Record<string, unknown>;
      if (row.type !== 'session.start') continue;
      const sessionId = stringField(objectField(row, 'data'), 'sessionId');
      if (sessionId) return sessionId;
    } catch {
      // Ignore partial lines until the session header record parses.
    }
  }
  return null;
}

export function parseCopilotTranscript(input: ParseCopilotTranscriptInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  const toolNamesById = new Map<string, string>();
  const emittedToolCalls = new Set<string>();
  let sessionId: string | null = null;
  let cwd: string | null = null;
  let model: string | null = null;
  let version: string | null = null;
  let startedAtMs: number | null = null;

  for (const { record, lineNumber, rawLine } of lines) {
    const type = stringField(record, 'type');
    const data = objectField(record, 'data') ?? {};
    const timestampMs = timestampMsFromValue(record.timestamp);
    startedAtMs ??= timestampMs;
    const recordKey = canonicalRecordKey(stringField(record, 'id'), rawLine);
    const parentId = stringField(record, 'parentId');
    const baseAttributes: Record<string, JsonValue> = {};

    if (type === 'session.start') {
      sessionId ??= stringField(data, 'sessionId');
      cwd ??= stringField(objectField(data, 'context'), 'cwd');
      model ??= stringField(data, 'selectedModel');
      version ??= stringField(data, 'copilotVersion');
      continue;
    }
    if (type === 'session.context_changed') {
      cwd ??= stringField(data, 'cwd');
      continue;
    }
    if (type === 'user.message') {
      const text = copilotText(data.content);
      if (!text) continue;
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordKey,
          parentId,
          kind: 'message',
          role: 'user',
          timestampMs,
          text,
          cwd,
          model: null,
          requestId: null,
          version,
          attributes: baseAttributes,
          usage: {},
          context: ctx,
        }),
      );
      continue;
    }
    if (type === 'assistant.message') {
      model ??= stringField(data, 'model');
      const reasoning = stringField(data, 'reasoningText');
      if (reasoning) {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'reasoning', 0),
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
            usage: {},
            context: ctx,
          }),
        );
      }
      const text = copilotText(data.content);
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
            cwd,
            model,
            requestId: null,
            version,
            attributes: baseAttributes,
            usage: {},
            context: ctx,
          }),
        );
      }
      const toolRequests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
      toolRequests.forEach((request, index) => {
        const call = asRecord(request);
        if (!call) return;
        const name = stringField(call, 'name');
        const callId = stringField(call, 'toolCallId') ?? stringField(call, 'id');
        if (!name) return;
        if (callId) {
          toolNamesById.set(callId, name);
          emittedToolCalls.add(callId);
        }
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
            toolCallId: callId,
            toolArguments: sanitizeTranscriptValue(
              call.arguments ?? call.args ?? call.input ?? null,
              input.sanitization,
            ),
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
    if (type === 'tool.execution_start') {
      model ??= stringField(data, 'model');
      const callId = stringField(data, 'toolCallId');
      const name = stringField(data, 'toolName');
      if (name && callId) toolNamesById.set(callId, name);
      if (!name || (callId && emittedToolCalls.has(callId))) continue;
      if (callId) emittedToolCalls.add(callId);
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordItemId(recordKey, 'tool-call', 0),
          parentId,
          kind: 'tool_call',
          role: 'assistant',
          timestampMs,
          text: null,
          toolName: name,
          toolCallId: callId,
          toolArguments: sanitizeTranscriptValue(data.arguments ?? null, input.sanitization),
          cwd,
          model,
          requestId: null,
          version,
          attributes: baseAttributes,
          usage: {},
          context: ctx,
        }),
      );
      continue;
    }
    if (type === 'tool.execution_complete') {
      const callId = stringField(data, 'toolCallId');
      const errorRecord = objectField(data, 'error');
      const errorText =
        stringField(errorRecord, 'message') ?? (typeof data.error === 'string' ? data.error : null);
      const success = data.success;
      const isError = success === false || errorText !== null;
      const resultRecord = asRecord(data.result) ?? null;
      const text =
        stringField(resultRecord, 'content') ??
        (typeof data.result === 'string' ? data.result : null) ??
        errorText;
      const resultValue = data.result ?? data.error ?? null;
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordItemId(recordKey, 'tool-result', 0),
          parentId,
          kind: 'tool_result',
          role: 'tool',
          timestampMs,
          text,
          toolName: callId ? (toolNamesById.get(callId) ?? null) : null,
          toolCallId: callId,
          toolResult: sanitizeTranscriptValue(resultValue, input.sanitization),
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
    }
  }

  const resolvedSessionId =
    sessionId ??
    input.fallbackSessionId ??
    transcriptSessionIdFromPath('copilot', input.filePath) ??
    'unknown';
  const fallbackTimestampMs = input.fallbackTimestampMs ?? startedAtMs;
  const normalized = normalizeTranscriptEvents(events, {
    cwd,
    version,
    ...(fallbackTimestampMs !== null ? { fallbackTimestampMs } : {}),
  });
  return {
    source: 'copilot',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('copilot', resolvedSessionId),
    traceId: deriveTranscriptTraceId('copilot', resolvedSessionId),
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

function copilotText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const record = asRecord(item);
    if (!record) continue;
    const text = stringField(record, 'text') ?? stringField(record, 'content');
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n') : null;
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
