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

export interface ParseKimiTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  sanitization?: TranscriptSanitizationOptions;
}

export type KimiTranscriptEntry =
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

export interface NormalizedKimiRecord {
  entries: KimiTranscriptEntry[];
  recordKey: string;
  parentKey: string | null;
  timestampMs: number | null;
  model: string | null;
  compacted: boolean;
  lifecycle?: { text: string | null };
}

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

export function parseKimiTranscript(input: ParseKimiTranscriptInput): AgentTranscript {
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  let currentModel: string | null = null;
  const sessionId = inferKimiSessionId(input.filePath);
  const cwd: string | null = null;

  for (const { record, lineNumber, rawLine } of lines) {
    const normalized = normalizeKimiRecord(record, rawLine);
    if (!normalized) continue;
    if (normalized.model) currentModel = normalized.model;
    if (normalized.lifecycle) {
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: normalized.recordKey,
          parentId: normalized.parentKey,
          kind: 'lifecycle',
          lifecycleType: 'context_compaction',
          role: null,
          timestampMs: normalized.timestampMs,
          text: normalized.lifecycle.text,
          cwd,
          model: currentModel,
          requestId: null,
          version: null,
          attributes: {
            'provon.transcript.record_type': stringField(record, 'type') ?? 'compaction',
          },
          usage: {},
          context: ctx,
        }),
      );
      continue;
    }
    for (const entry of normalized.entries) {
      const parentId = entry.id === normalized.recordKey ? null : normalized.parentKey;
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
            model: currentModel,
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
            model: currentModel,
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
            model: currentModel,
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
            model: currentModel,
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
            model: currentModel,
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

  const resolvedSessionId = sessionId ?? 'unknown';
  const normalizedEvents = normalizeTranscriptEvents(events, {
    cwd,
    version: null,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source: 'kimi',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('kimi', resolvedSessionId),
    traceId: deriveTranscriptTraceId('kimi', resolvedSessionId),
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

/** Whether one JSON record looks like a Kimi wire.jsonl record. */
export function isKimiTranscriptRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  if (!type) return false;
  if (
    type === 'context.append_message' ||
    type === 'context.append_loop_event' ||
    type === 'context.apply_compaction' ||
    type === 'turn.prompt' ||
    type === 'turn.ended'
  ) {
    return true;
  }
  return (
    type === 'metadata' &&
    typeof record.protocol_version === 'string' &&
    typeof record.created_at === 'number'
  );
}

/**
 * Normalize one Kimi wire record into transcript/guard delta items. Both the
 * trace parser and guard evidence call this so ids and item boundaries agree.
 */
export function normalizeKimiRecord(
  record: Record<string, unknown>,
  rawLine: string,
): NormalizedKimiRecord | null {
  const type = stringField(record, 'type');
  const lineTime = timestampMsFromValue(record.time);
  if (type === 'context.append_message') {
    const message = asRecord(record.message);
    if (!message) return null;
    const recordKey = canonicalRecordKey(
      stringField(message, 'id') ?? stringField(record, 'uuid') ?? stringField(record, 'id'),
      rawLine,
    );
    const role = stringField(message, 'role');
    const entries: KimiTranscriptEntry[] = [];
    const textParts = contentTextParts(message.content);
    const reasoningParts = contentReasoningParts(message.content);
    const calls = [
      ...toolCallsFromArray(message.toolCalls),
      ...toolCallsFromContentParts(message.content),
    ];
    if (role === 'user') {
      const origin = asRecord(message.origin);
      const originKind = origin ? stringField(origin, 'kind') : null;
      const source =
        !originKind || originKind === 'user'
          ? 'root_user'
          : originKind === 'subagent' || originKind === 'delegate'
            ? 'parent_agent'
            : 'unknown';
      const text = textParts.join('\n').trim();
      if (text) entries.push({ id: recordKey, kind: 'user', source, text });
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
    } else if (role === 'tool') {
      const callId =
        stringField(message, 'toolCallId') ?? stringField(message, 'tool_call_id') ?? '';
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
      timestampMs: lineTime,
      model: null,
      compacted: false,
    };
  }
  if (type === 'context.append_loop_event') {
    const event = asRecord(record.event);
    if (!event) return null;
    const eventType = stringField(event, 'type');
    const baseKey = canonicalRecordKey(
      stringField(event, 'uuid') ?? stringField(event, 'parentUuid'),
      rawLine,
    );
    const parentKey: string | null = null;
    if (eventType === 'content.part') {
      const part = asRecord(event.part);
      if (!part) return null;
      const block = typeof event.block === 'number' ? event.block : 0;
      const id = `${baseKey}:part:${block}`;
      const partType = stringField(part, 'type');
      if (partType === 'thinking' || partType === 'think' || partType === 'reasoning') {
        const text = stringField(part, 'text') ?? stringField(part, 'thinking') ?? '';
        if (!text.trim()) return null;
        return {
          entries: [{ id, kind: 'reasoning', text }],
          recordKey: baseKey,
          parentKey,
          timestampMs: lineTime,
          model: null,
          compacted: false,
        };
      }
      if (partType === 'text') {
        const text = stringField(part, 'text') ?? '';
        if (!text.trim()) return null;
        return {
          entries: [{ id, kind: 'assistant', text }],
          recordKey: baseKey,
          parentKey,
          timestampMs: lineTime,
          model: null,
          compacted: false,
        };
      }
      return null;
    }
    if (eventType === 'tool.call') {
      const name = stringField(event, 'name');
      if (!name) return null;
      const args = event.args ?? parseJsonStringOrRaw(event.argsRaw);
      return {
        entries: [
          {
            id: recordItemId(baseKey, 'tool-call', 0),
            kind: 'tool_call',
            ...(stringField(event, 'toolCallId')
              ? { callId: stringField(event, 'toolCallId')! }
              : {}),
            name,
            arguments: args ?? {},
          },
        ],
        recordKey: baseKey,
        parentKey,
        timestampMs: lineTime,
        model: null,
        compacted: false,
      };
    }
    if (eventType === 'tool.result') {
      const resultRecord = asRecord(event.result);
      const text = resultRecord
        ? resultText(resultRecord)
        : typeof event.result === 'string'
          ? event.result
          : '';
      const callId = stringField(event, 'toolCallId') ?? stringField(event, 'callId') ?? '';
      return {
        entries: [
          {
            id: recordItemId(baseKey, 'tool-result', 0),
            kind: 'tool_output',
            callId,
            text,
            ...(event.isError === true ? { isError: true } : {}),
          },
        ],
        recordKey: baseKey,
        parentKey,
        timestampMs: lineTime,
        model: null,
        compacted: false,
      };
    }
    if (eventType === 'step.end') {
      return {
        entries: [],
        recordKey: baseKey,
        parentKey,
        timestampMs: lineTime,
        model: stringField(event, 'model'),
        compacted: false,
      };
    }
    return null;
  }
  if (type === 'context.apply_compaction') {
    const recordKey = canonicalRecordKey(stringField(record, 'uuid'), rawLine);
    const summary = asRecord(record.summary);
    const text = summary ? contentTextParts(summary.content).join('\n') : null;
    return {
      entries: [],
      recordKey,
      parentKey: null,
      timestampMs: lineTime,
      model: null,
      compacted: true,
      lifecycle: { text: text?.trim() ? text.trim() : null },
    };
  }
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

function inferKimiSessionId(filePath: string | undefined): string | null {
  if (!filePath) return null;
  const match = /[\\/]sessions[\\/][^\\/]+[\\/]([^\\/]+)[\\/]/.exec(filePath);
  return match?.[1] ?? null;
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
      arguments: parseJsonStringOrRaw(call.arguments ?? call.args ?? call.input) ?? {},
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
      arguments: parseJsonStringOrRaw(record.arguments ?? record.args ?? record.input) ?? {},
    });
  }
  return out;
}

function parseJsonStringOrRaw(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

function resultText(result: Record<string, unknown>): string {
  const output = result.output;
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) {
    return output
      .map((part) => {
        const record = asRecord(part);
        return record && typeof record.text === 'string' ? record.text : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  const content = result.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const record = asRecord(part);
        return record && typeof record.text === 'string' ? record.text : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}
