import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import type { TranscriptSanitizationOptions } from './sanitization.js';
import type { AgentTranscript } from './transcript.js';

export interface ParseDroidTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

/**
 * Factory Droid session JSONL: a `session_start` header followed by
 * `type: "message"` records whose `message.content` uses Anthropic-style
 * blocks (`thinking`, `text`, `tool_use`, `tool_result`).
 */
export function isDroidTranscriptRecord(record: Record<string, unknown>): boolean {
  const type = record.type;
  if (type === 'session_start') {
    return typeof record.id === 'string' && typeof record.cwd === 'string';
  }
  if (type !== 'message' || typeof record.seq !== 'number') return false;
  const message = asRecord(record.message);
  return Boolean(message && typeof message.role === 'string');
}

export function isDroidTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /[\\/]\.factory[\\/]sessions[\\/]/i.test(filePath);
}

export function parseDroidTranscript(input: ParseDroidTranscriptInput): AgentTranscript {
  return parseClaudeCodeJsonlTranscript({
    ...input,
    source: 'droid',
    recordFormat: 'droid',
  });
}

/**
 * Record-carried Droid session id (`session_start.id`); null when the header
 * is absent so callers fall back to payload/path identity.
 */
export function readDroidSessionIdFromText(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as unknown;
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      const row = record as Record<string, unknown>;
      if (row.type !== 'session_start') continue;
      const id = row.id;
      if (typeof id === 'string' && id.trim()) return id;
    } catch {
      // Ignore partial lines; the first complete header record wins.
    }
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
