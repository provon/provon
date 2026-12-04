import type { AttributeValue } from '@provon/telemetry-schema';

const MAX_TEXT_CHARS = 16_000;
const MAX_JSON_CHARS = 8_000;
const MAX_REASON_CHARS = 400;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function stringField(value: unknown, key: string): string | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === 'string' && field ? field : undefined;
}

export function numberField(value: unknown, key: string): number | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined;
}

export function recordField(value: unknown, key: string): Record<string, unknown> | undefined {
  return asRecord(asRecord(value)?.[key]);
}

/** Model-facing visible text from a message's content blocks. */
export function textFromContent(content: unknown): string {
  return blocksText(content, 'text');
}

/** Private reasoning text, kept out of the visible assistant output. */
export function reasoningFromContent(content: unknown): string {
  return blocksText(content, 'reasoning');
}

function blocksText(content: unknown, kind: 'text' | 'reasoning'): string {
  if (typeof content === 'string') return kind === 'text' ? content : '';
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record || record.type !== kind) continue;
    if (typeof record.text === 'string' && record.text) parts.push(record.text);
  }
  return parts.join('\n');
}

const EXIT_CODE_MARKER = /exit code:\s*(\d+)/g;

/**
 * The bash tool's trailing `exit code: N` marker. Only bash results carry this
 * convention, so callers must gate on the tool name before treating a result
 * as failed.
 */
export function exitCodeFromText(text: string): number | undefined {
  let code: number | undefined;
  for (const match of text.matchAll(EXIT_CODE_MARKER)) code = Number(match[1]);
  return code;
}

/** Tool arguments as one string; the model produced them as raw JSON. */
export function argumentsText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return String(value);
  }
}

export function truncate(value: string, max = MAX_TEXT_CHARS): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function truncateJson(value: string, max = MAX_JSON_CHARS): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function boundReason(value: string | null | undefined): string {
  const reason = (value ?? '').trim() || 'Blocked by Provon policy.';
  return truncate(reason, MAX_REASON_CHARS);
}

/** Token usage attributes shared by chat spans and the turn root. */
export function usageAttributes(usage: unknown): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  const input = numberField(usage, 'inputTokens');
  const output = numberField(usage, 'outputTokens');
  const reasoning = numberField(usage, 'reasoningTokens');
  const cacheRead = numberField(usage, 'cacheReadTokens');
  const cacheWrite = numberField(usage, 'cacheWriteTokens');
  if (input !== undefined) out['gen_ai.usage.input_tokens'] = input;
  if (output !== undefined) out['gen_ai.usage.output_tokens'] = output;
  if (reasoning !== undefined) out['gen_ai.usage.reasoning.output_tokens'] = reasoning;
  if (cacheRead !== undefined) out['gen_ai.usage.cache_read.input_tokens'] = cacheRead;
  if (cacheWrite !== undefined) out['gen_ai.usage.cache_creation.input_tokens'] = cacheWrite;
  return out;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
