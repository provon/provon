import type { JsonValue } from '@provon/telemetry-schema/json';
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
import type {
  AgentTranscript,
  AgentTranscriptEvent,
  AgentTranscriptLifecycleType,
} from './transcript.js';
import { sanitizeTranscriptValue, type TranscriptSanitizationOptions } from './sanitization.js';

export interface ParseAntigravityTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  sanitization?: TranscriptSanitizationOptions;
}

const STEP_TOOL_NAMES: Record<string, string> = {
  RUN_COMMAND: 'run_command',
  VIEW_FILE: 'view_file',
  LIST_DIRECTORY: 'list_directory',
  GREP_SEARCH: 'grep_search',
  SEARCH_WEB: 'search_web',
  CODE_ACTION: 'code_action',
};

interface ParsedLine {
  record: Record<string, unknown>;
  lineNumber: number;
  rawLine: string;
}

export function parseAntigravityTranscript(
  input: ParseAntigravityTranscriptInput,
): AgentTranscript {
  const warnings: string[] = [];
  const ctx: TranscriptEventContext = {
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.sanitization ? { sanitization: input.sanitization } : {}),
  };
  const lines = parseJsonl(input.text, warnings);
  const events: AgentTranscriptEvent[] = [];
  const pendingToolCalls: Array<{ name: string; callId: string }> = [];
  const sessionId = inferAntigravitySessionId(input.filePath);
  let cwd: string | null = null;
  const version: string | null = null;

  for (const { record, lineNumber, rawLine } of lines) {
    const recordKey = canonicalRecordKey(
      stringField(record, 'uuid') ?? stringField(record, 'id'),
      rawLine,
    );
    const source = stringField(record, 'source');
    const type = stringField(record, 'type');
    const timestampMs = timestampMsFromValue(
      record.created_at ?? record.createdAt ?? record.timestamp,
    );
    const model =
      stringField(record, 'model') ??
      stringField(record, 'modelName') ??
      stringField(record, 'model_name');
    const content = antigravityText(record.content ?? record.Text);
    const metadataCwd = extractMetadataCwd(record.content);
    if (!cwd && metadataCwd) cwd = metadataCwd;

    if (source === 'USER_EXPLICIT' || type === 'USER_INPUT') {
      const text = cleanAntigravityUserText(content);
      if (text) {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordKey,
            parentId: null,
            kind: 'message',
            role: 'user',
            timestampMs,
            text,
            cwd,
            model,
            requestId: null,
            version,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      }
      continue;
    }

    if (
      source === 'MODEL' &&
      (type === 'PLANNER_RESPONSE' || type === null || type === undefined || type === '')
    ) {
      if (content && content.trim()) {
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordKey,
            parentId: null,
            kind: 'message',
            role: 'assistant',
            timestampMs,
            text: content,
            cwd,
            model,
            requestId: null,
            version,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      }
      const toolCalls = record.tool_calls ?? record.toolCalls;
      if (Array.isArray(toolCalls)) {
        toolCalls.forEach((call, index) => {
          if (!call || typeof call !== 'object' || Array.isArray(call)) return;
          const callRecord = call as Record<string, unknown>;
          const fn = callRecord.function;
          const fnRecord =
            fn && typeof fn === 'object' && !Array.isArray(fn)
              ? (fn as Record<string, unknown>)
              : null;
          const name = stringField(callRecord, 'name') ?? stringField(fnRecord, 'name');
          if (!name) return;
          const rawArgs =
            callRecord.args ??
            callRecord.arguments ??
            callRecord.input ??
            fnRecord?.arguments ??
            null;
          const callId = antigravityToolCallId(callRecord, recordKey, index);
          pendingToolCalls.push({ name, callId });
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
                decodeAntigravityArgs(rawArgs),
                input.sanitization,
              ),
              cwd,
              model,
              requestId: null,
              version,
              attributes: {},
              usage: {},
              context: ctx,
            }),
          );
        });
      }
      continue;
    }

    // Antigravity CLI writes tool output as MODEL/GENERIC records (and legacy
    // step-named records). Associate the result with the pending tool call so
    // the result span attaches to its call span.
    if (source === 'MODEL' && type && (type === 'GENERIC' || STEP_TOOL_NAMES[type] !== undefined)) {
      const recordError =
        typeof record.error === 'string' && record.error.trim() ? record.error : null;
      const resultText = content ?? recordError;
      if (resultText && resultText.trim()) {
        const pending = pendingToolCalls.shift() ?? null;
        const isError = record.status === 'ERROR' || recordError !== null;
        events.push(
          buildTranscriptEvent({
            lineNumber,
            id: recordItemId(recordKey, 'tool-result', 0),
            parentId: recordKey,
            kind: 'tool_result',
            role: 'tool',
            timestampMs,
            text: resultText,
            toolName: pending?.name ?? STEP_TOOL_NAMES[type] ?? null,
            toolCallId: pending?.callId ?? null,
            toolResult: sanitizeTranscriptValue(resultText, input.sanitization),
            status: isError ? 'error' : 'ok',
            cwd,
            model,
            requestId: null,
            version,
            attributes: {},
            usage: {},
            context: ctx,
          }),
        );
      }
      continue;
    }

    if (type === 'CHECKPOINT' || type === 'COMPACTION') {
      const lifecycleType: AgentTranscriptLifecycleType = 'compaction_boundary';
      events.push(
        buildTranscriptEvent({
          lineNumber,
          id: recordKey,
          parentId: null,
          kind: 'lifecycle',
          lifecycleType,
          role: null,
          timestampMs,
          text: null,
          cwd,
          model,
          requestId: null,
          version,
          attributes: {},
          usage: {},
          context: ctx,
        }),
      );
    }
  }

  const resolvedSessionId = sessionId ?? 'unknown';
  const normalized = normalizeTranscriptEvents(events, {
    cwd,
    version,
    ...(input.fallbackTimestampMs !== undefined
      ? { fallbackTimestampMs: input.fallbackTimestampMs }
      : {}),
  });
  return {
    source: 'antigravity',
    sessionId: resolvedSessionId,
    conversationId: transcriptConversationId('antigravity', resolvedSessionId),
    traceId: deriveTranscriptTraceId('antigravity', resolvedSessionId),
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

/** Whether one parsed JSON record looks like an Antigravity transcript line. */
export function isAntigravityTranscriptRecord(record: Record<string, unknown>): boolean {
  const source = stringField(record, 'source');
  const type = stringField(record, 'type');
  if (source === 'USER_EXPLICIT' || source === 'MODEL') {
    return 'content' in record || 'tool_calls' in record || 'toolCalls' in record || type !== null;
  }
  if (type === 'USER_INPUT' || type === 'PLANNER_RESPONSE' || type === 'CHECKPOINT') {
    return 'content' in record || 'created_at' in record || 'createdAt' in record;
  }
  return false;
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

function inferAntigravitySessionId(filePath: string | undefined): string | null {
  if (!filePath) return null;
  const match = /[\\/]brain[\\/]([^\\/]+)[\\/]/.exec(filePath);
  return match?.[1] ? match[1] : null;
}

function antigravityText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.text === 'string') return record.text;
    if (typeof record.content === 'string') return record.content;
  }
  return null;
}

/**
 * Antigravity wraps the human request in `<USER_REQUEST>` and appends
 * runtime metadata blocks (`ADDITIONAL_METADATA`, `USER_SETTINGS_CHANGE`, ...).
 * Strip every metadata block, then unwrap the request wherever it sits.
 */
export function cleanAntigravityUserText(text: string | null): string | null {
  if (!text) return null;
  let cleaned = text
    .replace(
      /<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|SYSTEM_REMINDER|ENVIRONMENT_CONTEXT)>[\s\S]*?<\/\1>/g,
      '',
    )
    .trim();
  const wrapped = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(cleaned);
  if (wrapped) cleaned = wrapped[1]!.trim();
  return cleaned || null;
}

function extractMetadataCwd(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/.exec(value);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const cwd = (parsed as Record<string, unknown>).cwd;
      if (typeof cwd === 'string' && cwd.trim()) return cwd;
    }
  } catch {
    /* metadata is untrusted; ignore unparseable blocks */
  }
  return null;
}

function decodeAntigravityArgs(value: unknown): JsonValue | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed) as JsonValue;
    } catch {
      return trimmed;
    }
  }
  if (value === undefined || value === null) return null;
  return value as JsonValue;
}

function antigravityToolCallId(
  call: Record<string, unknown>,
  recordKey: string,
  index: number,
): string {
  return (
    stringField(call, 'id') ??
    stringField(call, 'call_id') ??
    stringField(call, 'callId') ??
    recordItemId(recordKey, 'tool-call', index)
  );
}
