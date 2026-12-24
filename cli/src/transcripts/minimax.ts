import {
  buildTranscriptEvent,
  normalizeTranscriptEvents,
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
import type { AgentTranscript, AgentTranscriptEvent } from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseMinimaxTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

export type MinimaxTranscriptEntry =
  | { id: string; kind: 'user'; source: 'root_user' | 'parent_agent' | 'unknown'; text: string }
  | { id: string; kind: 'assistant'; text: string }
  | { id: string; kind: 'reasoning'; text: string }
  | { id: string; kind: 'tool_call'; callId?: string; name: string; arguments: unknown }
  | {
      id: string;
      kind: 'tool_output';
      callId: string;
      name?: string;
      text: string;
      isError?: boolean;
    };

export interface NormalizedMinimaxRecord {
  entries: MinimaxTranscriptEntry[];
  recordKey: string;
  parentKey: string | null;
  timestampMs: number | null;
  compacted: boolean;
  lifecycle?: { text: string | null };
}

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

export function parseMinimaxTranscript(input: ParseMinimaxTranscriptInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  const sessionId = inferMinimaxSessionId(input.filePath);
  const cwd: string | null = null;

  for (const { record, lineNumber, rawLine } of lines) {
    const normalized = normalizeMinimaxRecord(record, rawLine);
    if (!normalized) continue;
    if (normalized.lifecycle) {
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: normalized.recordKey,
          parentId: null,
          kind: 'lifecycle',
          lifecycleType: 'context_compaction',
          role: null,
          timestampMs: normalized.timestampMs,
          text: normalized.lifecycle.text,
          cwd,
          model: null,
          requestId: null,
          version: null,
          attributes: { 'provon.transcript.record_type': 'compactionSummary' },
          usage: {},
          context: ctx,
        }),
      );
      continue;
    }
    for (const entry of normalized.entries) {
      const parentId = entry.id === normalized.recordKey ? null : normalized.recordKey;
      if (entry.kind === 'user') {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: entry.id,
            recordKey: normalized.recordKey,
            parentId,
            kind: 'message',
            role: 'user',
            timestampMs: normalized.timestampMs,
            text: entry.text,
            cwd,
            model: null,
            requestId: null,
            version: null,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      } else if (entry.kind === 'assistant') {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: entry.id,
            recordKey: normalized.recordKey,
            parentId,
            kind: 'message',
            role: 'assistant',
            timestampMs: normalized.timestampMs,
            text: entry.text,
            cwd,
            model: null,
            requestId: null,
            version: null,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      } else if (entry.kind === 'reasoning') {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: entry.id,
            recordKey: normalized.recordKey,
            parentId,
            kind: 'reasoning',
            role: 'assistant',
            timestampMs: normalized.timestampMs,
            text: entry.text,
            cwd,
            model: null,
            requestId: null,
            version: null,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      } else if (entry.kind === 'tool_call') {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: entry.id,
            recordKey: normalized.recordKey,
            parentId,
            kind: 'tool_call',
            role: 'assistant',
            timestampMs: normalized.timestampMs,
            text: null,
            toolName: entry.name,
            toolCallId: entry.callId ?? null,
            toolArguments: sanitizeTranscriptValue(entry.arguments, input.sanitization),
            cwd,
            model: null,
            requestId: null,
            version: null,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      } else {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: entry.id,
            recordKey: normalized.recordKey,
            parentId,
            kind: 'tool_result',
            role: 'tool',
            timestampMs: normalized.timestampMs,
            text: entry.text,
            toolName: entry.name ?? null,
            toolCallId: entry.callId || null,
            toolResult: sanitizeTranscriptValue(entry.text, input.sanitization),
            status: entry.isError ? 'error' : 'ok',
            cwd,
            model: null,
            requestId: null,
            version: null,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      }
    }
  }

  const resolvedSessionId = sessionId ?? input.fallbackSessionId ?? 'unknown';
  const normalizedEvents = normalizeTranscriptEvents(events, {
    cwd,
    version: null,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source: 'minimax',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('minimax', resolvedSessionId),
    traceId: deriveTranscriptTraceId('minimax', resolvedSessionId),
    projectPath: null,
    cwd,
    startedAtMs: normalizedEvents.startedAtMs,
    endedAtMs: normalizedEvents.endedAtMs,
    sourceFiles: input.filePath ? [input.filePath] : [],
    attributes: {},
    events: normalizedEvents.events,
    warnings,
  };
}

/** Whether one JSON record looks like a MiniMax Code messages.jsonl envelope. */
export function isMinimaxTranscriptRecord(record: Record<string, unknown>): boolean {
  if (typeof record.message_id !== 'string' || typeof record.turn_id !== 'string') return false;
  const message = asRecord(record.message);
  return Boolean(message && stringField(message, 'role'));
}

/**
 * MCode hooks point `transcript_path` at a Claude-Code-compatible snapshot
 * (`minimax-plugin-hooks/transcripts/<hash>.compatible.jsonl`) whose records use
 * `mvs_...` session ids rather than the canonical `messages.jsonl` envelope.
 */
export function isMinimaxCompatibleTranscriptRecord(record: Record<string, unknown>): boolean {
  const sessionId = stringField(record, 'sessionId');
  if (!sessionId || !sessionId.startsWith('mvs_')) return false;
  return typeof record.uuid === 'string' || typeof record.type === 'string';
}

export function isMinimaxCompatibleTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return (
    /[\\/]minimax-plugin-hooks[\\/]/i.test(filePath) ||
    /\.compatible\.jsonl$/i.test(filePath) ||
    /[\\/]\.minimax[\\/].*[\\/]transcripts[\\/]/i.test(filePath)
  );
}

/** Normalize one MiniMax canonical-history envelope for trace and guard projections. */
export function normalizeMinimaxRecord(
  record: Record<string, unknown>,
  rawLine: string,
): NormalizedMinimaxRecord | null {
  if (!('message' in record)) return null;
  const message = asRecord(record.message);
  if (!message) return null;
  const role = stringField(message, 'role');
  if (!role) return null;
  const recordKey = canonicalRecordKey(
    stringField(record, 'message_id') ?? stringField(message, 'id'),
    rawLine,
  );
  const timestampMs = timestampMsFromValue(message.timestamp ?? record.timestamp);
  if (role === 'compactionSummary') {
    const summary = stringField(message, 'summary');
    return {
      entries: [],
      recordKey,
      parentKey: null,
      timestampMs,
      compacted: true,
      lifecycle: { text: summary?.trim() ? summary : null },
    };
  }
  const entries: MinimaxTranscriptEntry[] = [];
  const textParts = contentTextParts(message.content);
  const reasoningParts = contentReasoningParts(message.content);
  const calls = [
    ...toolCallsFromArray(message.toolCalls),
    ...toolCallsFromContentParts(message.content),
  ];
  if (role === 'user') {
    const text = textParts.join('\n').trim();
    if (text) entries.push({ id: recordKey, kind: 'user', source: 'root_user', text });
  } else if (role === 'assistant') {
    const text = textParts.join('\n').trim();
    if (text) entries.push({ id: recordKey, kind: 'assistant', text });
    reasoningParts.forEach((part, index) => {
      entries.push({
        id: recordItemId(recordKey, 'reasoning', index),
        kind: 'reasoning',
        text: part,
      });
    });
    calls.forEach((call, index) => {
      entries.push({
        id: recordItemId(recordKey, 'tool-call', index),
        kind: 'tool_call',
        ...(call.id ? { callId: call.id } : {}),
        name: call.name,
        arguments: call.arguments,
      });
    });
  } else if (role === 'toolResult' || role === 'tool') {
    const callId = stringField(message, 'toolCallId') ?? stringField(message, 'tool_call_id') ?? '';
    entries.push({
      id: recordItemId(recordKey, 'tool-result', 0),
      kind: 'tool_output',
      callId,
      ...(stringField(message, 'toolName') ? { name: stringField(message, 'toolName')! } : {}),
      text: textParts.join('\n'),
      ...(message.isError === true ? { isError: true } : {}),
    });
  }
  return {
    entries,
    recordKey,
    parentKey: recordKey,
    timestampMs,
    compacted: false,
  };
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

function inferMinimaxSessionId(filePath: string | undefined): string | null {
  if (!filePath) return null;
  const segments = filePath.split(/[\\/]/);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] ?? '';
    const marker = segment.indexOf('session_');
    if (marker === -1) continue;
    const encoded = segment.slice(marker + 'session_'.length);
    if (!encoded) continue;
    try {
      const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
      if (decoded && /^[\x20-\x7E]+$/.test(decoded)) return decoded;
    } catch {
      /* fall through to raw segment */
    }
    return encoded;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function contentTextParts(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const part of value) {
    const record = asRecord(part);
    if (!record) continue;
    const type = stringField(record, 'type');
    if (type === 'text' && typeof record.text === 'string') out.push(record.text);
  }
  return out;
}

function contentReasoningParts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const part of value) {
    const record = asRecord(part);
    if (!record) continue;
    const type = stringField(record, 'type');
    if (type !== 'thinking' && type !== 'think' && type !== 'reasoning') continue;
    const text =
      stringField(record, 'text') ??
      stringField(record, 'thinking') ??
      stringField(record, 'reasoning');
    if (text?.trim()) out.push(text);
  }
  return out;
}

function toolCallsFromArray(value: unknown): Array<{
  id?: string;
  name: string;
  arguments: unknown;
}> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ id?: string; name: string; arguments: unknown }> = [];
  for (const item of value) {
    const call = asRecord(item);
    if (!call) continue;
    const name = stringField(call, 'name') ?? stringField(call, 'toolName');
    if (!name) continue;
    out.push({
      ...(stringField(call, 'id') ? { id: stringField(call, 'id')! } : {}),
      name,
      arguments: decodeArguments(call.arguments ?? call.args ?? call.input),
    });
  }
  return out;
}

function toolCallsFromContentParts(value: unknown): Array<{
  id?: string;
  name: string;
  arguments: unknown;
}> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ id?: string; name: string; arguments: unknown }> = [];
  for (const part of value) {
    const record = asRecord(part);
    if (!record) continue;
    if (stringField(record, 'type') !== 'toolCall') continue;
    const name = stringField(record, 'name');
    if (!name) continue;
    out.push({
      ...(stringField(record, 'id') ? { id: stringField(record, 'id')! } : {}),
      name,
      arguments: decodeArguments(record.arguments ?? record.args ?? record.input),
    });
  }
  return out;
}

function decodeArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  const trimmed = value.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}
