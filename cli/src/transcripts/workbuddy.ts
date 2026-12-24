import {
  buildTranscriptEvent,
  normalizeTranscriptEvents,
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

export interface ParseWorkbuddyTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
  /** WorkBuddy-format hosts share this transcript layout. */
  source?: 'workbuddy' | 'codebuddy';
}

export type WorkbuddyTranscriptEntry =
  | { id: string; kind: 'user'; source: 'root_user' | 'parent_agent' | 'unknown'; text: string }
  | { id: string; kind: 'assistant'; text: string }
  | { id: string; kind: 'tool_call'; callId?: string; name: string; arguments: unknown }
  | {
      id: string;
      kind: 'tool_output';
      callId: string;
      name?: string;
      text: string;
      isError?: boolean;
    };

export interface NormalizedWorkbuddyRecord {
  entries: WorkbuddyTranscriptEntry[];
  recordKey: string;
  timestampMs: number | null;
  compacted: boolean;
  lifecycle?: { text: string | null };
}

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

const CUSTOM_HISTORY_TYPES = new Set([
  'custom-title',
  'ai-title',
  'file-history-snapshot',
  'summary',
  'topic',
  'goal-result',
  'goal-progress',
  'resend-fork-notice',
]);

export function parseWorkbuddyTranscript(input: ParseWorkbuddyTranscriptInput): AgentTranscript {
  const source = input.source ?? 'workbuddy';
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const active = new Set(activeWorkbuddyRecordIndexes(lines.map((line) => line.record)));
  const events: AgentTranscriptEvent[] = [];
  let recordSessionId: string | null = null;
  const cwd: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    if (!active.has(index)) continue;
    const { record, lineNumber, rawLine } = lines[index]!;
    recordSessionId ??= field(record, 'sessionId');
    const normalized = normalizeWorkbuddyRecord(record, rawLine);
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
          attributes: { 'provon.transcript.record_type': field(record, 'type') ?? 'message' },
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

  const resolvedSessionId =
    source === 'codebuddy'
      ? (recordSessionId ?? input.fallbackSessionId ?? inferWorkbuddySessionId(input.filePath))
      : (input.fallbackSessionId ?? inferWorkbuddySessionId(input.filePath) ?? recordSessionId);
  const finalSessionId = resolvedSessionId ?? 'unknown';
  const normalizedEvents = normalizeTranscriptEvents(events, {
    cwd,
    version: null,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source,
    sessionId: finalSessionId,
    conversationId: transcriptConversationId(source, finalSessionId),
    traceId: deriveTranscriptTraceId(source, finalSessionId),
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

export function isWorkbuddyTranscriptRecord(record: Record<string, unknown>): boolean {
  const type = field(record, 'type');
  if (type === 'function_call' || type === 'function_call_result') return true;
  return (
    type === 'message' &&
    (record.role === 'user' || record.role === 'assistant') &&
    (typeof record.content === 'string' || Array.isArray(record.content))
  );
}

/**
 * WorkBuddy keeps a conversation tree (edits/resends fork a new child). Follow
 * the newest leaf back through `parentId` so abandoned branches stay out of the
 * projection.
 */
export function activeWorkbuddyRecordIndexes(
  records: readonly Record<string, unknown>[],
): number[] {
  let linked = false;
  let compacted = false;
  let leaf = '';
  for (const row of records) {
    const parent = field(row, 'parentId');
    const logical = field(row, 'logicalParentId');
    linked = linked || parent !== '' || logical !== '';
    compacted = compacted || (logical !== '' && parent === '');
    const id = field(row, 'id');
    if (id && !CUSTOM_HISTORY_TYPES.has(field(row, 'type'))) leaf = id;
  }
  if (!linked) return records.map((_, index) => index);
  const keep = new Array<boolean>(records.length).fill(false);
  for (let index = records.length - 1; index >= 0 && leaf !== ''; index -= 1) {
    if (field(records[index], 'id') !== leaf) continue;
    keep[index] = true;
    while (index > 0 && field(records[index - 1], 'id') === leaf) {
      index -= 1;
      keep[index] = true;
    }
    const row = records[index]!;
    leaf = field(row, 'parentId');
    if (leaf === '') {
      const provider = asRecord(row.providerData);
      const compactionBoundary =
        compacted || index === records.length - 1 || field(provider, 'agent') === 'compact';
      if (compactionBoundary) leaf = field(row, 'logicalParentId');
    }
  }
  const selected = keep.map((value, index) => (value ? index : -1)).filter((index) => index >= 0);
  return selected.length > 0 ? selected : records.map((_, index) => index);
}

export function normalizeWorkbuddyRecord(
  record: Record<string, unknown>,
  rawLine: string,
): NormalizedWorkbuddyRecord | null {
  const type = field(record, 'type');
  if (type === 'reasoning' || CUSTOM_HISTORY_TYPES.has(type)) return null;
  const timestampMs = timestampMsFromValue(record.timestamp);
  const compacted = field(record, 'logicalParentId') !== '' && field(record, 'parentId') === '';
  if (type === 'message') {
    const provider = asRecord(record.providerData);
    const internal =
      provider?.skipRun === true ||
      provider?.isCompactInternal === true ||
      field(provider, 'agent') === 'compact';
    const role = field(record, 'role');
    if ((role !== 'user' && role !== 'assistant') || internal) return null;
    const raw = rawTextFromContent(record.content);
    const text = role === 'user' ? cleanUserText(raw) : raw;
    if (!text) return null;
    const recordKey = workbuddyRecordKey(record, rawLine);
    return {
      entries: [
        {
          id: recordKey,
          kind: role === 'user' ? 'user' : 'assistant',
          ...(role === 'user' ? { source: 'root_user' as const } : {}),
          text,
        } as WorkbuddyTranscriptEntry,
      ],
      recordKey,
      timestampMs,
      compacted,
    };
  }
  if (type === 'function_call') {
    const name = field(record, 'name') || field(record, 'toolName');
    if (!name) return null;
    const callId = field(record, 'callId') || field(record, 'call_id');
    const recordKey = workbuddyRecordKey(record, rawLine);
    return {
      entries: [
        {
          id: recordItemId(recordKey, 'tool-call', 0),
          kind: 'tool_call',
          ...(callId ? { callId } : {}),
          name,
          arguments: decodeArguments(record.arguments ?? record.input ?? record.args),
        },
      ],
      recordKey,
      timestampMs,
      compacted,
    };
  }
  if (type === 'function_call_result') {
    const callId = field(record, 'callId') || field(record, 'call_id');
    const recordKey = workbuddyRecordKey(record, rawLine);
    const text = outputText(record.output);
    const isError =
      record.isError === true || record.is_error === true || field(record, 'status') === 'error';
    return {
      entries: [
        {
          id: recordItemId(recordKey, 'tool-result', 0),
          kind: 'tool_output',
          callId,
          text,
          ...(isError ? { isError: true } : {}),
        },
      ],
      recordKey,
      timestampMs,
      compacted,
    };
  }
  return null;
}

function field(record: Record<string, unknown> | null | undefined, key: string): string {
  return typeof record?.[key] === 'string' ? (record[key] as string) : '';
}

function workbuddyRecordKey(record: Record<string, unknown>, rawLine: string): string {
  const id = field(record, 'id');
  if (!id) return canonicalRecordKey(null, rawLine);
  const key = JSON.stringify([
    id,
    field(record, 'type'),
    field(record, 'callId'),
    field(record, 'role'),
  ]);
  return canonicalRecordKey(key, rawLine);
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

function inferWorkbuddySessionId(filePath: string | undefined): string | null {
  if (!filePath) return null;
  const basename = filePath.split(/[\\/]/).at(-1);
  if (!basename) return null;
  const withoutExtension = basename.replace(/\.jsonl$/i, '');
  return withoutExtension || null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function rawTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record) continue;
    const type = field(record, 'type');
    if (type !== 'input_text' && type !== 'output_text' && type !== 'text') continue;
    const text = field(record, 'text');
    if (text) parts.push(text);
  }
  return parts.join('\n').trim();
}

function cleanUserText(text: string): string {
  let trimmed = text.trim();
  const wrapped =
    ((trimmed.startsWith('<system-reminder') || trimmed.startsWith('<cb_summary>')) &&
      (trimmed.endsWith('</system-reminder>') || trimmed.endsWith('</cb_summary>'))) ||
    trimmed.startsWith('<additional_data');
  if (wrapped) {
    const start = trimmed.indexOf('<user_query>');
    const end = trimmed.lastIndexOf('</user_query>');
    if (start >= 0 && end > start) {
      return trimmed.slice(start + '<user_query>'.length, end).trim();
    }
  }
  // CodeBuddy prepends hook-injected reminders to the human turn without a
  // surrounding wrapper; drop those blocks and keep the visible request.
  trimmed = trimmed.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>\s*/g, '').trim();
  trimmed = trimmed.replace(/^(?:<additional_data>[\s\S]*?<\/additional_data>\s*)+/, '').trim();
  if (trimmed.startsWith('<user_query>') && trimmed.endsWith('</user_query>')) {
    return trimmed.slice('<user_query>'.length, trimmed.length - '</user_query>'.length).trim();
  }
  return trimmed.trim();
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const text = rawTextFromContent(value);
    return text || safeJson(value);
  }
  const record = asRecord(value);
  if (!record) return '';
  if (field(record, 'type') === 'text') return field(record, 'text');
  return safeJson(record);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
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
