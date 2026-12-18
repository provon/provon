import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import { parseCodexJsonlTranscript } from './codex.js';
import { parsePiTranscript } from './pi.js';
import type { TranscriptSanitizationOptions } from './sanitization.js';
import type { AgentTranscript, AgentTranscriptSource } from './transcript.js';

export interface ParseAgentTranscriptInput {
  text: string;
  filePath?: string;
  sanitization?: TranscriptSanitizationOptions;
  sourceOverride?: AgentTranscriptSource;
}

export interface AgentTranscriptDetection {
  source: AgentTranscriptSource;
  format:
    | 'claude-code-jsonl'
    | 'codex-jsonl'
    | 'pi-jsonl'
    | 'pi-json'
    | 'generic-json'
    | 'generic-jsonl';
}

export function parseAgentTranscript(input: ParseAgentTranscriptInput): AgentTranscript {
  const detection = detectAgentTranscriptFormat({ text: input.text, filePath: input.filePath });
  const source = input.sourceOverride ?? detection.source;

  if (source === 'codex') return parseCodexJsonlTranscript(input);
  if (source === 'pi') return parsePiTranscript(input);
  if (source === 'generic') {
    return parsePiTranscript({ ...input, source: 'generic' });
  }
  return parseClaudeCodeJsonlTranscript(input);
}

export function detectAgentTranscriptFormat(input: {
  text: string;
  filePath?: string;
}): AgentTranscriptDetection {
  const records = sampleRecords(input.text);
  if (records.some(isCodexRecord)) {
    return {
      source: 'codex',
      format: 'codex-jsonl',
    };
  }
  if (records.some(isPiRecord)) {
    return {
      source: 'pi',
      format: input.filePath?.toLowerCase().endsWith('.json') ? 'pi-json' : 'pi-jsonl',
    };
  }
  if (records.some(isClaudeCodeRecord)) {
    return {
      source: 'claude-code',
      format: 'claude-code-jsonl',
    };
  }
  if (records.some(isGenericMessageRecord)) {
    return {
      source: 'generic',
      format: input.filePath?.toLowerCase().endsWith('.json') ? 'generic-json' : 'generic-jsonl',
    };
  }
  return {
    source: 'generic',
    format: input.filePath?.toLowerCase().endsWith('.json') ? 'generic-json' : 'generic-jsonl',
  };
}

function sampleRecords(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const records = flattenJsonRecords(parsed);
      if (records.length > 0) return records.slice(0, 50);
    } catch {
      // Fall through to JSONL parsing.
    }
  }

  const out: Record<string, unknown>[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (out.length >= 50) break;
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      out.push(...flattenJsonRecords(parsed).slice(0, 50 - out.length));
    } catch {
      // Ignore malformed/incomplete sampled lines.
    }
  }
  return out;
}

function flattenJsonRecords(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(flattenJsonRecords);
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  for (const key of ['events', 'messages', 'turns', 'records']) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      return [record, ...nested.flatMap(flattenJsonRecords)];
    }
  }
  return [record];
}

function isCodexRecord(record: Record<string, unknown>): boolean {
  const topType = stringField(record, 'type');
  const payload = objectField(record, 'payload');
  const payloadType = stringField(payload, 'type');
  return (
    topType === 'session_meta' ||
    topType === 'turn_context' ||
    topType === 'event_msg' ||
    topType === 'response_item' ||
    [
      'user_message',
      'agent_message',
      'message',
      'reasoning',
      'agent_reasoning',
      'function_call',
      'function_call_output',
      'custom_tool_call',
      'custom_tool_call_output',
      'exec_command_end',
      'patch_apply_end',
      'web_search_call',
      'web_search_end',
      'tool_search_call',
      'tool_search_output',
    ].includes(payloadType ?? '')
  );
}

function isPiRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  const message = objectField(record, 'message');
  return (
    type === 'model_change' ||
    type === 'thinking_level_change' ||
    (type === 'session' && typeof record.version === 'number' && typeof record.cwd === 'string') ||
    (type === 'message' && Boolean(message) && typeof message?.role === 'string')
  );
}

function isClaudeCodeRecord(record: Record<string, unknown>): boolean {
  const type = stringField(record, 'type');
  const message = objectField(record, 'message');
  return (
    typeof record.uuid === 'string' ||
    typeof record.parentUuid === 'string' ||
    typeof record.sessionId === 'string' ||
    ((type === 'user' || type === 'assistant' || type === 'summary') && Boolean(message))
  );
}

function isGenericMessageRecord(record: Record<string, unknown>): boolean {
  const message = objectField(record, 'message');
  if (typeof record.role === 'string' && hasContent(record)) return true;
  if (message && typeof message.role === 'string' && hasContent(message)) return true;
  return false;
}

function hasContent(record: Record<string, unknown>): boolean {
  return (
    typeof record.content === 'string' ||
    Array.isArray(record.content) ||
    typeof record.text === 'string' ||
    typeof record.message === 'string'
  );
}

function objectField(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  const value = record?.[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
