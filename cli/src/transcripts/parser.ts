import { isAntigravityTranscriptRecord, parseAntigravityTranscript } from './antigravity.js';
import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import {
  isCodebuddyTranscriptPath,
  isCodebuddyTranscriptRecord,
  parseCodebuddyTranscript,
} from './codebuddy.js';
import { parseCodexJsonlTranscript } from './codex.js';
import {
  isCopilotEventRecord,
  isCopilotTranscriptPath,
  parseCopilotTranscript,
} from './copilot.js';
import {
  isCursorTranscriptPath,
  isCursorTranscriptRecord,
  parseCursorTranscript,
} from './cursor.js';
import { isDroidTranscriptPath, isDroidTranscriptRecord, parseDroidTranscript } from './droid.js';
import { isKimiTranscriptRecord, parseKimiTranscript } from './kimi.js';
import {
  isMinimaxCompatibleTranscriptPath,
  isMinimaxCompatibleTranscriptRecord,
  isMinimaxTranscriptRecord,
  parseMinimaxTranscript,
} from './minimax.js';
import { parsePiTranscript } from './pi.js';
import { isQwenTranscriptPath, isQwenTranscriptRecord, parseQwenTranscript } from './qwen.js';
import { isWorkbuddyTranscriptRecord, parseWorkbuddyTranscript } from './workbuddy.js';
import type { TranscriptSanitizationOptions } from './sanitization.js';
import type { AgentTranscript, AgentTranscriptSource } from './transcript.js';

export interface ParseAgentTranscriptInput {
  text: string;
  filePath?: string;
  sanitization?: TranscriptSanitizationOptions;
  sourceOverride?: AgentTranscriptSource;
  /** Fallback identity when a transient transcript carries no host session id. */
  fallbackSessionId?: string;
  /** Deterministic base time for records that carry no timestamps (usually file time). */
  fallbackTimestampMs?: number;
}

export interface AgentTranscriptDetection {
  source: AgentTranscriptSource;
  format:
    | 'claude-code-jsonl'
    | 'codebuddy-jsonl'
    | 'codex-jsonl'
    | 'copilot-jsonl'
    | 'cursor-jsonl'
    | 'droid-jsonl'
    | 'pi-jsonl'
    | 'pi-json'
    | 'qwen-jsonl'
    | 'antigravity-jsonl'
    | 'kimi-jsonl'
    | 'minimax-jsonl'
    | 'minimax-compatible-jsonl'
    | 'workbuddy-jsonl'
    | 'generic-json'
    | 'generic-jsonl';
}

export function parseAgentTranscript(input: ParseAgentTranscriptInput): AgentTranscript {
  const detection = detectAgentTranscriptFormat({ text: input.text, filePath: input.filePath });
  const source = input.sourceOverride ?? detection.source;

  if (source === 'codex') return parseCodexJsonlTranscript(input);
  if (source === 'pi') return parsePiTranscript(input);
  if (source === 'hermes') return parsePiTranscript({ ...input, source: 'hermes' });
  if (source === 'antigravity') return parseAntigravityTranscript(input);
  if (source === 'kimi') return parseKimiTranscript(input);
  if (source === 'minimax') {
    if (detection.format === 'minimax-jsonl') return parseMinimaxTranscript(input);
    return parseClaudeCodeJsonlTranscript({ ...input, source: 'minimax' });
  }
  if (source === 'codebuddy') return parseCodebuddyTranscript(input);
  if (source === 'droid') return parseDroidTranscript(input);
  if (source === 'qwen') return parseQwenTranscript(input);
  if (source === 'cursor') return parseCursorTranscript(input);
  if (source === 'copilot') return parseCopilotTranscript(input);
  if (source === 'trae') return parsePiTranscript({ ...input, source: 'trae' });
  if (source === 'workbuddy') return parseWorkbuddyTranscript(input);
  if (source === 'generic') {
    return parsePiTranscript({ ...input, source: 'generic' });
  }
  return parseClaudeCodeJsonlTranscript({ ...input, source: 'claude-code' });
}

export function detectAgentTranscriptFormat(input: {
  text: string;
  filePath?: string;
}): AgentTranscriptDetection {
  const records = sampleRecords(input.text);
  const filePath = input.filePath;
  if (records.some(isCodexRecord)) {
    return {
      source: 'codex',
      format: 'codex-jsonl',
    };
  }
  if (records.some(isAntigravityTranscriptRecord)) {
    return {
      source: 'antigravity',
      format: 'antigravity-jsonl',
    };
  }
  if (records.some(isKimiTranscriptRecord)) {
    return {
      source: 'kimi',
      format: 'kimi-jsonl',
    };
  }
  if (records.some(isMinimaxTranscriptRecord)) {
    return {
      source: 'minimax',
      format: 'minimax-jsonl',
    };
  }
  if (
    records.some(isMinimaxCompatibleTranscriptRecord) ||
    (isMinimaxCompatibleTranscriptPath(filePath) && records.some(isClaudeCodeRecord))
  ) {
    return {
      source: 'minimax',
      format: 'minimax-compatible-jsonl',
    };
  }
  if (
    records.some(isCodebuddyTranscriptRecord) ||
    (isCodebuddyTranscriptPath(filePath) && records.length > 0)
  ) {
    return {
      source: 'codebuddy',
      format: 'codebuddy-jsonl',
    };
  }
  if (records.some(isWorkbuddyTranscriptRecord)) {
    return {
      source: 'workbuddy',
      format: 'workbuddy-jsonl',
    };
  }
  if (
    records.some(isDroidTranscriptRecord) ||
    (isDroidTranscriptPath(filePath) && records.length > 0)
  ) {
    return {
      source: 'droid',
      format: 'droid-jsonl',
    };
  }
  if (
    records.some(isQwenTranscriptRecord) ||
    (isQwenTranscriptPath(filePath) && records.length > 0)
  ) {
    return {
      source: 'qwen',
      format: 'qwen-jsonl',
    };
  }
  if (
    records.some(isCopilotEventRecord) ||
    (isCopilotTranscriptPath(filePath) && records.length > 0)
  ) {
    return {
      source: 'copilot',
      format: 'copilot-jsonl',
    };
  }
  if (
    records.some(isCursorTranscriptRecord) ||
    (isCursorTranscriptPath(filePath) && records.length > 0)
  ) {
    return {
      source: 'cursor',
      format: 'cursor-jsonl',
    };
  }
  if (records.some(isPiRecord)) {
    return {
      source: 'pi',
      format: filePath?.toLowerCase().endsWith('.json') ? 'pi-json' : 'pi-jsonl',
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
      format: filePath?.toLowerCase().endsWith('.json') ? 'generic-json' : 'generic-jsonl',
    };
  }
  return {
    source: 'generic',
    format: filePath?.toLowerCase().endsWith('.json') ? 'generic-json' : 'generic-jsonl',
  };
}

/** Whether the sampled text contains at least one parseable JSON record. */
export function hasTranscriptRecords(text: string): boolean {
  return sampleRecords(text).length > 0;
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
