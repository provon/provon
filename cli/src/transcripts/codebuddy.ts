import type { TranscriptSanitizationOptions } from './sanitization.js';
import type { AgentTranscript } from './transcript.js';
import { parseWorkbuddyTranscript, type ParseWorkbuddyTranscriptInput } from './workbuddy.js';

export interface ParseCodebuddyTranscriptInput {
  text: string;
  filePath?: string;
  fallbackTimestampMs?: number;
  fallbackSessionId?: string;
  sanitization?: TranscriptSanitizationOptions;
}

/**
 * CodeBuddy Code writes a WorkBuddy-family conversation tree but stamps every
 * record with its own markers (`__codebuddyLocal`, `session-meta`, codebuddy
 * trace baggage). Detecting those first keeps a CodeBuddy session from being
 * attributed to the WorkBuddy host.
 */
export function isCodebuddyTranscriptRecord(record: Record<string, unknown>): boolean {
  if (record.__codebuddyLocal !== undefined) return true;
  const type = record.type;
  if (type === 'session-meta') return true;
  const meta = asRecord(record._meta);
  const baggage = typeof meta?.baggage === 'string' ? meta.baggage : '';
  if (baggage.includes('codebuddy.')) return true;
  const providerData = asRecord(record.providerData);
  return typeof providerData?.['codebuddy.ai/toolMode'] === 'string';
}

export function isCodebuddyTranscriptPath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  return /[\\/]\.codebuddy[\\/]projects[\\/]/i.test(filePath);
}

export function parseCodebuddyTranscript(input: ParseCodebuddyTranscriptInput): AgentTranscript {
  const workbuddyInput: ParseWorkbuddyTranscriptInput = {
    ...input,
    source: 'codebuddy',
  };
  return parseWorkbuddyTranscript(workbuddyInput);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
